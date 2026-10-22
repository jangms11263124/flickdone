import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, lt, max, sql } from 'drizzle-orm';
import type { Request } from 'express';
import { ApiError } from '../common/api-error';
import { IdempotencyService } from '../common/idempotency.service';
import type { IdempotentResponse, Tx } from '../common/idempotency.service';
import { uuidv7 } from '../common/uuid';
import { parseBody } from '../common/validation';
import { DRIZZLE } from '../db/drizzle.module';
import type { Db } from '../db/drizzle.module';
import {
  notifications,
  orderItems,
  orders,
  orderStatusEvents,
  policySettings,
  quoteRevisionItems,
  users,
} from '../db/schema';
import { OrderAuthentication } from './order-authentication';
import type { OrderActor } from './order-authentication';
import { expectedDueDate } from './order-creation.service';
import { assertInitialQueueTransition } from './order-queue.policy';
import { remakeVatKrw, unpaidRemakeKrw } from './order-remake';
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
    // 최초 제작 투입만 기록한다. 재제작 되돌림은 이 시각을 다시 쓰지 않는다.
    ...(toStatus === 'QUEUED' &&
    !isRollback(order, toStatus) &&
    order.productionStartedAt === null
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

/** 첫 출력·첫 완료만 알린다. 재제작으로 다시 거치는 PRINTING·COMPLETED는 알리지 않는다 */
async function notificationTemplate(
  tx: Tx,
  order: Order,
  toStatus: Status,
  seq: number,
) {
  if (toStatus === 'PRINTING' && order.printingStartedAt !== null)
    return undefined;
  if (toStatus === 'COMPLETED' && order.remakeCount > 0) {
    const [completed] = await tx
      .select({ seq: orderStatusEvents.seq })
      .from(orderStatusEvents)
      .where(
        and(
          eq(orderStatusEvents.orderId, order.id),
          eq(orderStatusEvents.toStatus, 'COMPLETED'),
          eq(orderStatusEvents.applied, true),
          lt(orderStatusEvents.seq, seq),
        ),
      )
      .limit(1);
    if (completed) return undefined;
  }
  return TEMPLATES[toStatus];
}

function bodyField(body: unknown, name: string): unknown {
  return typeof body === 'object' && body !== null && name in body
    ? (body as Record<string, unknown>)[name]
    : undefined;
}

function invalidField(path: string, reason: string): ApiError {
  return new ApiError(
    HttpStatus.BAD_REQUEST,
    'VALIDATION_FAILED',
    '요청 형식이 올바르지 않습니다',
    { fields: [{ path, reason }] },
  );
}

const isRollback = (order: Order, toStatus: Status) =>
  toStatus === 'QUEUED' &&
  (order.status === 'PRINTING' || order.status === 'COMPLETED');

const kstDate = (at: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(at);

async function calendarHolidays(tx: Tx): Promise<string[]> {
  const [calendar] = await tx
    .select()
    .from(policySettings)
    .where(eq(policySettings.key, 'CALENDAR'));
  const holidays = calendar?.value.holidays;
  if (!Array.isArray(holidays) || !holidays.every((h) => typeof h === 'string'))
    throw new Error('영업일 달력 설정이 없습니다.');
  return holidays;
}

/** 미납 재제작 청구가 있으면 귀책과 상관없이 다시 출력하지 못한다 (ERD 6.6) */
async function assertRemakePaid(tx: Tx, order: Order) {
  if ((await unpaidRemakeKrw(tx, order)) > 0) {
    throw new ApiError(
      HttpStatus.CONFLICT,
      'PAYMENT_REQUIRED',
      '재제작 추가 청구의 입금이 확인된 뒤 출력할 수 있습니다',
      { reason: 'REMAKE_CHARGE' },
    );
  }
}

/**
 * 재제작 되돌림이 이력·주문에 남기는 값 (api.md 7장 되돌림, ERD 6.6).
 * 사유·귀책은 되돌림인지(현재 상태) 알아야 검사할 수 있어 주문을 잠근 뒤 본다.
 */
async function remakePlan(
  tx: Tx,
  order: Order,
  command: OrderStatusCommand,
  now: Date,
) {
  if (!command.reason)
    throw invalidField('reason', '되돌림에는 사유가 필요합니다');
  if (!command.fault)
    throw invalidField('fault', '되돌림에는 귀책이 필요합니다');
  const rollback = {
    isRollback: true,
    rollbackItemNos: command.itemNos ?? null,
    fault: command.fault,
  };
  const remakeCount = order.remakeCount + 1;
  if (command.fault === 'COMPANY')
    return { event: rollback, order: { remakeCount } };
  const lines = await tx
    .select({
      lineTotalKrw: orderItems.lineTotalKrw,
      days: quoteRevisionItems.leadTimeBusinessDays,
    })
    .from(orderItems)
    .innerJoin(
      quoteRevisionItems,
      eq(quoteRevisionItems.id, orderItems.quoteRevisionItemId),
    )
    .where(remadeItems(order, command));
  const charge =
    command.remakeChargeKrw ??
    lines.reduce((sum, line) => sum + line.lineTotalKrw, 0);
  // 품목이 없거나 납기 일수가 비면 expectedDueDate가 데이터 오류로 거부한다.
  const days = Math.max(...lines.map((line) => line.days ?? Number.NaN));
  const dueDate = expectedDueDate(
    kstDate(now),
    days,
    await calendarHolidays(tx),
  );
  const remakeChargeKrw = order.remakeChargeKrw + charge;
  const remakeChargeVatKrw =
    order.remakeChargeVatKrw + remakeVatKrw(charge, order.vatRate);
  // 입금액(안전 정수)과 맞출 수 없는 청구는 쓰기 전에 막는다. 주문 대금 경로와 같은 검사.
  if (!Number.isSafeInteger(remakeChargeKrw + remakeChargeVatKrw))
    throw new TypeError('재제작 청구 금액을 안전하게 처리할 수 없습니다.');
  return {
    event: {
      ...rollback,
      remakeChargeKrw: charge,
      remakeDueDate: new Date(`${dueDate}T00:00:00Z`),
    },
    order: { remakeCount, remakeChargeKrw, remakeChargeVatKrw },
  };
}

/** 재제작할 품목. itemNos를 생략하면 전 품목 */
function remadeItems(order: Order, command: OrderStatusCommand) {
  return and(
    eq(orderItems.orderId, order.id),
    command.itemNos ? inArray(orderItems.itemNo, command.itemNos) : undefined,
  );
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
    if (
      actor.role === 'CUSTOMER' &&
      bodyField(body, 'toStatus') !== 'CANCELLED'
    ) {
      throw new ApiError(
        HttpStatus.FORBIDDEN,
        'FORBIDDEN',
        '주문 상태 변경 권한이 없습니다',
      );
    }
    const [order] = await this.db
      .select({ id: orders.id, customerId: orders.customerId })
      .from(orders)
      .where(eq(orders.orderNo, orderNo));
    assertVisible(order, actor);
    await this.assertOwnItems(order.id, bodyField(body, 'itemNos'));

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
        return this.recordTransition(tx, lockedOrder, actor, command);
      },
    );
  }

  /** 명세 처리 순서 2단계(소유·관계): 이 주문의 품목이 아닌 번호는 멱등성·본문 검사 전에 400 */
  private async assertOwnItems(orderId: string, itemNos: unknown) {
    if (!Array.isArray(itemNos)) return; // 형식 오류는 본문 검사에서 거른다.
    const requested: unknown[] = itemNos;
    const own = await this.db
      .select({ itemNo: orderItems.itemNo })
      .from(orderItems)
      .where(eq(orderItems.orderId, orderId));
    const known = new Set<unknown>(own.map((item) => item.itemNo));
    if (requested.some((no) => typeof no === 'string' && !known.has(no)))
      throw invalidField('itemNos', '이 주문의 품목 번호가 아닙니다');
  }

  private async recordTransition(
    tx: Tx,
    order: Order,
    actor: OrderActor,
    command: OrderStatusCommand,
  ) {
    const { toStatus } = command;
    const rollback = isRollback(order, toStatus);
    if (!rollback) assertStatusTransition(order, actor.role, toStatus);
    if (toStatus === 'PRINTING' && order.status === 'QUEUED')
      await assertRemakePaid(tx, order);
    const [clock] = (
      await tx.execute(sql`SELECT clock_timestamp()::text AS now`)
    ).rows as { now: string }[];
    if (!clock) throw new Error('DB 시각을 확인할 수 없습니다.');
    const now = new Date(clock.now);
    const remake = rollback
      ? await remakePlan(tx, order, command, now)
      : undefined;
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
        ...remake?.event,
      })
      .returning();
    if (!event) throw new Error('주문 상태 이력을 저장하지 못했습니다.');
    if (!duplicate) {
      await tx
        .update(orders)
        .set({ ...appliedChanges(order, toStatus, now), ...remake?.order })
        .where(eq(orders.id, order.id));
      if (remake) await this.applyRemake(tx, order, command, event.seq);
      const template = await notificationTemplate(
        tx,
        order,
        toStatus,
        event.seq,
      );
      if (template)
        await this.notifyCustomer(
          tx,
          order,
          template,
          `ORDER:${order.id}:${event.seq}`,
        );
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

  /** 품목 재제작 횟수 +1, 고객 귀책이면 청구액·부가세·새 납기 안내 (api.md 7장 되돌림 표) */
  private async applyRemake(
    tx: Tx,
    order: Order,
    command: OrderStatusCommand,
    seq: number,
  ) {
    await tx
      .update(orderItems)
      .set({ remakeCount: sql`${orderItems.remakeCount} + 1` })
      .where(remadeItems(order, command));
    if (command.fault === 'CUSTOMER')
      await this.notifyCustomer(
        tx,
        order,
        'ORDER_REMAKE_CHARGE',
        `REMAKE_CHARGE:${order.id}:${seq}`,
      );
  }

  /** 발송은 알림 담당(Jira 131)이 한다. 여기서는 같은 트랜잭션에 PENDING 행만 만든다 */
  private async notifyCustomer(
    tx: Tx,
    order: Order,
    template: string,
    dedupeKey: string,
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
      dedupeKey,
      status: 'PENDING',
    });
  }
}
