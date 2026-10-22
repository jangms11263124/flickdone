import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { eq, max, sql } from 'drizzle-orm';
import type { Request } from 'express';
import { ApiError } from '../common/api-error';
import { IdempotencyService } from '../common/idempotency.service';
import type { IdempotentResponse, Tx } from '../common/idempotency.service';
import { uuidv7 } from '../common/uuid';
import { parseBody } from '../common/validation';
import { DRIZZLE } from '../db/drizzle.module';
import type { Db } from '../db/drizzle.module';
import { notifications, orders, orderStatusEvents, users } from '../db/schema';
import { OrderAuthentication } from './order-authentication';
import type { OrderActor } from './order-authentication';
import { assertInitialQueueTransition } from './order-queue.policy';
import { orderStatusSchema } from './order-status.schema';
import type { OrderStatusCommand } from './order-status.schema';

type Order = typeof orders.$inferSelect;
type Account = typeof users.$inferSelect;
type Status = Order['status'];

const FINAL = new Set<Status>(['SHIPPED', 'CANCELLED', 'REJECTED']);
/** 운영자 제작 진행·반려: 바꿀 상태 → 지금 있어야 하는 상태 */
const FROM: Partial<Record<Status, Status>> = {
  PRINTING: 'QUEUED',
  COMPLETED: 'PRINTING',
  SHIPPED: 'COMPLETED',
  REJECTED: 'REVIEWING',
};
const CANCELLABLE: Record<OrderActor['role'], readonly Status[]> = {
  CUSTOMER: ['RECEIVED', 'REVIEWING'],
  OPERATOR: ['RECEIVED', 'REVIEWING', 'QUEUED'],
  ADMIN: ['RECEIVED', 'REVIEWING', 'QUEUED'],
};
/** 고객에게 메일을 보내는 전이 (api.md 7장 알림) */
const TEMPLATES: Partial<Record<Status, string>> = {
  PRINTING: 'ORDER_PRINTING',
  COMPLETED: 'ORDER_COMPLETED',
  SHIPPED: 'ORDER_SHIPPED',
  CANCELLED: 'ORDER_CANCELLED',
  REJECTED: 'ORDER_REJECTED',
};

function invalidTransition(): ApiError {
  return new ApiError(
    HttpStatus.CONFLICT,
    'INVALID_STATUS_TRANSITION',
    '현재 상태에서 요청한 상태로 바꿀 수 없습니다',
  );
}

export function assertReviewTransition(status: Order['status']): void {
  if (status !== 'RECEIVED' && status !== 'REVIEWING') {
    throw new ApiError(
      HttpStatus.CONFLICT,
      'INVALID_STATUS_TRANSITION',
      '현재 상태에서 주문 검토로 전환할 수 없습니다',
    );
  }
}

/** 사람 사용자의 전이 규칙 (ERD 6.2). 같은 상태면 통과시켜 DUPLICATE로 기록한다 */
function assertStatusTransition(
  order: Pick<Order, 'status' | 'paymentStatus' | 'printingStartedAt'>,
  role: OrderActor['role'],
  toStatus: Status,
): void {
  if (order.status === toStatus) return;
  if (FINAL.has(order.status)) throw invalidTransition();
  if (toStatus === 'REVIEWING') return assertReviewTransition(order.status);
  if (toStatus === 'QUEUED') return assertInitialQueueTransition(order);
  const allowed =
    toStatus === 'CANCELLED'
      ? order.printingStartedAt === null &&
        CANCELLABLE[role].includes(order.status)
      : FROM[toStatus] === order.status;
  if (!allowed) throw invalidTransition();
}

/** 적용된 전이가 주문 행에 남기는 값 */
function appliedChanges(order: Order, toStatus: Status, now: Date) {
  const ended = toStatus === 'CANCELLED' || toStatus === 'REJECTED';
  return {
    status: toStatus,
    statusOccurredAt: now,
    updatedAt: now,
    ...(toStatus === 'QUEUED' && order.productionStartedAt === null
      ? { productionStartedAt: now }
      : {}),
    ...(toStatus === 'PRINTING' && order.printingStartedAt === null
      ? { printingStartedAt: now }
      : {}),
    ...(ended && order.paymentStatus === 'PAID'
      ? { paymentStatus: 'REFUND_REQUESTED' as const }
      : {}),
  };
}

// shortcut: 재제작 뒤 두 번째 COMPLETED도 알림을 만든다, 되돌림(Jira 128)을 붙일 때 "첫 COMPLETED"만 남긴다
function notificationTemplate(order: Order, toStatus: Status) {
  if (toStatus === 'PRINTING' && order.printingStartedAt !== null)
    return undefined;
  return TEMPLATES[toStatus];
}

function requestedStatus(body: unknown): unknown {
  return typeof body === 'object' && body !== null && 'toStatus' in body
    ? body.toStatus
    : undefined;
}

function assertActiveActor(
  account: Account | undefined,
  actor: OrderActor,
): void {
  if (
    account?.status !== 'ACTIVE' ||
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

/** 고객은 내 주문만 찾을 수 있다. 잠그기 전과 잠근 뒤 모두 확인한다 (api.md 0장 동시성) */
function assertVisible<T extends Pick<Order, 'customerId'>>(
  order: T | undefined,
  actor: OrderActor,
): asserts order is T {
  if (
    !order ||
    (actor.role === 'CUSTOMER' && order.customerId !== actor.userId)
  ) {
    throw new ApiError(
      HttpStatus.NOT_FOUND,
      'NOT_FOUND',
      '주문을 찾을 수 없습니다',
    );
  }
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
    // 고객은 취소만 보낼 수 있다. 소유·멱등성·본문 검사보다 먼저 거른다.
    if (actor.role === 'CUSTOMER' && requestedStatus(body) !== 'CANCELLED') {
      throw new ApiError(
        HttpStatus.FORBIDDEN,
        'FORBIDDEN',
        '주문 상태 변경 권한이 없습니다',
      );
    }
    const [order] = await this.db
      .select({ customerId: orders.customerId })
      .from(orders)
      .where(eq(orders.orderNo, orderNo));
    assertVisible(order, actor);

    return this.idempotency.execute(
      {
        scope: { type: 'USER', id: actor.userId },
        key: request.get('Idempotency-Key'),
        required: false, // 사람 사용자 요청은 선택. MES 경로(필수)는 Jira 130에서 연결한다.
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
        assertVisible(lockedOrder, actor);
        if (
          command.toStatus === 'QUEUED' &&
          ['PRINTING', 'COMPLETED'].includes(lockedOrder.status)
        ) {
          // 재제작 되돌림(Jira 128)을 이 지점에 연결한다. 유효한 재제작을 금지 전이로 바꾸지 않는다.
          throw new Error('재제작 되돌림 담당의 연결이 필요합니다.');
        }
        return this.recordTransition(tx, lockedOrder, actor, command);
      },
    );
  }

  private async recordTransition(
    tx: Tx,
    order: Order,
    actor: OrderActor,
    command: OrderStatusCommand,
  ) {
    const { toStatus } = command;
    assertStatusTransition(order, actor.role, toStatus);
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
        id: uuidv7(),
        orderId: order.id,
        seq: (sequence?.latest ?? 0) + 1,
        fromStatus: order.status,
        toStatus,
        applied: !duplicate,
        notAppliedReason: duplicate ? 'DUPLICATE' : null,
        actorType: actor.role === 'CUSTOMER' ? 'CUSTOMER' : 'OPERATOR',
        actorUserId: actor.userId,
        source: 'WEB',
        reason: command.reason || null,
        occurredAt: now,
        recordedAt: now,
      })
      .returning();
    if (!event) throw new Error('주문 상태 이력을 저장하지 못했습니다.');
    if (!duplicate) {
      await tx
        .update(orders)
        .set(appliedChanges(order, toStatus, now))
        .where(eq(orders.id, order.id));
      const template = notificationTemplate(order, toStatus);
      if (template) await this.notifyCustomer(tx, order, event.seq, template);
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

  /** 발송은 알림 담당(Jira 131)이 한다. 여기서는 같은 트랜잭션에 PENDING 행만 만든다 */
  private async notifyCustomer(
    tx: Tx,
    order: Order,
    seq: number,
    template: string,
  ) {
    const [customer] = await tx
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, order.customerId));
    if (!customer) throw new Error('주문의 고객 정보를 찾을 수 없습니다.');
    await tx.insert(notifications).values({
      id: uuidv7(),
      userId: order.customerId,
      orderId: order.id,
      channel: 'EMAIL',
      template,
      recipientEmail: customer.email,
      dedupeKey: `ORDER:${order.id}:${seq}`,
      status: 'PENDING',
    });
  }
}
