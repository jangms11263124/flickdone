import { randomBytes } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { eq, max, sql } from 'drizzle-orm';
import type { Request } from 'express';
import { ApiError } from '../common/api-error';
import { IdempotencyService } from '../common/idempotency.service';
import type { IdempotentResponse, Tx } from '../common/idempotency.service';
import { parseBody } from '../common/validation';
import { DRIZZLE } from '../db/drizzle.module';
import type { Db } from '../db/drizzle.module';
import { orders, orderStatusEvents, users } from '../db/schema';
import { OrderAuthentication } from './order-authentication';
import type { OrderActor } from './order-authentication';
import { assertInitialQueueTransition } from './order-queue.policy';
import { orderStatusSchema } from './order-status.schema';
import type { OrderStatusCommand } from './order-status.schema';

type Order = typeof orders.$inferSelect;
type Account = typeof users.$inferSelect;

export function assertReviewTransition(status: Order['status']): void {
  if (status !== 'RECEIVED' && status !== 'REVIEWING') {
    throw new ApiError(
      HttpStatus.CONFLICT,
      'INVALID_STATUS_TRANSITION',
      '현재 상태에서 주문 검토로 전환할 수 없습니다',
    );
  }
}

function assertActiveActor(
  account: Account | undefined,
  actor: OrderActor,
): void {
  if (
    !account ||
    account.status !== 'ACTIVE' ||
    account.deletedAt ||
    account.role !== actor.role ||
    account.tokenVersion !== actor.tokenVersion
  ) {
    throw new ApiError(
      HttpStatus.UNAUTHORIZED,
      'UNAUTHORIZED',
      '인증이 필요합니다',
    );
  }
}

function eventId(): string {
  const bytes = randomBytes(16);
  bytes.writeUIntBE(Date.now(), 0, 6);
  bytes[6] = 0x70 | ((bytes[6] ?? 0) & 0x0f);
  bytes[8] = 0x80 | ((bytes[8] ?? 0) & 0x3f);
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

@Injectable()
export class OrderStatusService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly authentication: OrderAuthentication,
    private readonly idempotency: IdempotencyService,
  ) {}

  async change(
    request: Request,
    orderNo: string,
    body: unknown,
  ): Promise<IdempotentResponse> {
    const actor = await this.authentication.authenticate(request);
    // 재생 응답도 비활성·탈퇴·역할 변경된 사용자가 받을 수 없어야 한다.
    const [account] = await this.db
      .select()
      .from(users)
      .where(eq(users.id, actor.userId));
    assertActiveActor(account, actor);
    if (actor.role !== 'OPERATOR' && actor.role !== 'ADMIN') {
      throw new ApiError(
        HttpStatus.FORBIDDEN,
        'FORBIDDEN',
        '주문 상태 변경 권한이 없습니다',
      );
    }
    const [order] = await this.db
      .select({ id: orders.id })
      .from(orders)
      .where(eq(orders.orderNo, orderNo));
    if (!order)
      throw new ApiError(
        HttpStatus.NOT_FOUND,
        'NOT_FOUND',
        '주문을 찾을 수 없습니다',
      );

    return this.idempotency.execute(
      {
        scope: { type: 'USER', id: actor.userId },
        key: request.get('Idempotency-Key'),
        required: false, // 운영자·관리자 요청은 선택. MES 경로는 이 이슈 범위가 아니다.
        method: request.method,
        path: request.path,
        body,
      },
      async (tx) => {
        const command = parseBody(orderStatusSchema, body);
        // 업무는 공통 모듈이 연 트랜잭션 하나에서만 수행한다.
        const [lockedAccount] = await tx
          .select()
          .from(users)
          .where(eq(users.id, actor.userId))
          .for('share');
        assertActiveActor(lockedAccount, actor);
        const [lockedOrder] = await tx
          .select()
          .from(orders)
          .where(eq(orders.orderNo, orderNo))
          .for('update');
        if (!lockedOrder)
          throw new ApiError(
            HttpStatus.NOT_FOUND,
            'NOT_FOUND',
            '주문을 찾을 수 없습니다',
          );
        if (
          (command.toStatus !== 'REVIEWING' && command.toStatus !== 'QUEUED') ||
          (command.toStatus === 'QUEUED' &&
            ['PRINTING', 'COMPLETED'].includes(lockedOrder.status))
        ) {
          // 취소·출력·재제작 담당 분기를 이 지점에 연결한다. 유효한 재제작을 금지 전이로 바꾸지 않는다.
          throw new Error('해당 주문 상태 전이 담당의 연결이 필요합니다.');
        }
        return this.recordTransition(
          tx,
          lockedOrder,
          actor,
          command,
          command.toStatus,
        );
      },
    );
  }

  private async recordTransition(
    tx: Tx,
    order: Order,
    actor: OrderActor,
    command: OrderStatusCommand,
    toStatus: 'REVIEWING' | 'QUEUED',
  ) {
    if (toStatus === 'REVIEWING') assertReviewTransition(order.status);
    else assertInitialQueueTransition(order);
    const [clock] = (
      await tx.execute(sql`SELECT clock_timestamp()::text AS now`)
    ).rows as { now: string }[];
    if (!clock) throw new Error('DB 시각을 확인할 수 없습니다.');
    const now = new Date(clock.now);
    const [sequence] = await tx
      .select({ latest: max(orderStatusEvents.seq) })
      .from(orderStatusEvents)
      .where(eq(orderStatusEvents.orderId, order.id));
    const duplicate = order.status === toStatus;
    const [event] = await tx
      .insert(orderStatusEvents)
      .values({
        id: eventId(),
        orderId: order.id,
        seq: (sequence?.latest ?? 0) + 1,
        fromStatus: order.status,
        toStatus,
        applied: !duplicate,
        notAppliedReason: duplicate ? 'DUPLICATE' : null,
        actorType: 'OPERATOR',
        actorUserId: actor.userId,
        source: 'WEB',
        reason: command.reason ?? null,
        occurredAt: now,
        recordedAt: now,
      })
      .returning();
    if (!event) throw new Error('주문 상태 이력을 저장하지 못했습니다.');
    if (!duplicate) {
      await tx
        .update(orders)
        .set({
          status: toStatus,
          statusOccurredAt: now,
          updatedAt: now,
          ...(toStatus === 'QUEUED' && order.productionStartedAt === null
            ? { productionStartedAt: now }
            : {}),
        })
        .where(eq(orders.id, order.id));
    }
    return {
      status: duplicate ? 200 : 201,
      body: {
        seq: event.seq,
        fromStatus: order.status,
        toStatus,
        applied: !duplicate,
        recordedAt: event.recordedAt.toISOString(),
        ...(duplicate ? { notAppliedReason: 'DUPLICATE' } : {}),
      },
    };
  }
}
