import { posix } from 'node:path';
import { HttpStatus, Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
} from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import type { PgSelect } from 'drizzle-orm/pg-core';
import type { Request } from 'express';
import {
  SERVICE_TOKEN_PREFIX,
  ServiceTokenAuthenticator,
} from '../auth/auth.guard';
import { ApiError } from '../common/api-error';
import { parseBody } from '../common/validation';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import {
  meshAnalyses,
  orderStatus,
  orders,
  orderItems,
  orderStatusEvents,
  paymentStatus,
  payments,
  quotes,
  quoteRevisions,
  uploadedFiles,
  users,
} from '../db/schema';
import {
  destinationText,
  loadMasterNames,
  orderCodes,
  orderDocument,
  recipientText,
  supplierFromEnv,
  type ConfigReader,
} from '../documents/business-documents';
import { renderPdf } from '../documents/pdf-renderer';
import { fileDeleted } from '../files/file-errors';
import {
  CONTENT_TYPES,
  ObjectStorage,
  SIGNED_URL_TTL_SECONDS,
  StorageUnavailableError,
  type FileFormat,
} from '../storage/object-storage';
import { OrderAuthentication, type OrderActor } from './order-authentication';
import { calendarHolidays, kstDate } from './business-calendar';
import { expectedDueDate, paymentDueDate } from './order-creation.service';
import {
  memberOrderDetailSchema,
  orderDetailResponseSchema,
  orderEventQuerySchema,
  orderEventsResponseSchema,
  orderListQuerySchema,
  orderListResponseSchema,
  productionFileResponseSchema,
  type OrderListQuery,
} from './order-query.schema';
import {
  resolveProductionFile,
  unitConversionRequired,
  type ProductionFile,
} from './production-file';

type ReadActor = { kind: 'USER'; user: OrderActor } | { kind: 'SERVICE' };
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const dateText = (
  column:
    | typeof quoteRevisions.requestedDueDate
    | typeof orderItems.requestedDueDate
    | typeof orderStatusEvents.remakeDueDate
    | typeof orders.paymentDueDate,
) => sql<string | null>`${column}::text`;
const timestamp = (date: Date | null) => date?.toISOString() ?? null;
const today = sql`(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Seoul')::date`;
const pendingStatuses = [
  'RECEIVED',
  'REVIEWING',
  'QUEUED',
  'PRINTING',
  'COMPLETED',
] as const;
// 출력용 파일을 주는 주문 상태 (ERD 6.4). 취소·반려·출고면 409 → MES는 이것으로 취소를 안다
const productionStatuses: ReadonlySet<(typeof orderStatus.enumValues)[number]> =
  new Set(['QUEUED', 'PRINTING', 'COMPLETED']);
function chargeAmount(total: number, vat: number) {
  if (
    ![total, vat, total + vat].every(
      (value) => Number.isSafeInteger(value) && value >= 0,
    )
  )
    throw new TypeError('주문의 청구 금액을 안전하게 처리할 수 없습니다.');
  return total + vat;
}
const baseSummary = {
  orderNo: orders.orderNo,
  status: orders.status,
  remakeCount: orders.remakeCount,
  requestedDueDate: dateText(quoteRevisions.requestedDueDate),
  createdAt: orders.createdAt,
  itemsCount: sql<number>`(SELECT count(*)::int FROM ${orderItems} WHERE ${orderItems.orderId} = ${orders.id})`,
};
const memberSummary = {
  ...baseSummary,
  paymentStatus: orders.paymentStatus,
  total: orders.totalKrw,
  vat: orders.vatKrw,
  currency: orders.currency,
  paymentDueDate: dateText(orders.paymentDueDate),
  kstToday: sql<string>`${today}::text`,
};
/** 회원·직원 목록에만 더하는 요약 (08, S15P31D110-286). 상세는 품목·재제작 청구로 따로 준다 */
const memberListExtras = {
  firstFileName: sql<
    string | null
  >`(SELECT f.original_name FROM ${orderItems} oi JOIN ${uploadedFiles} f ON f.id = oi.file_id WHERE oi.order_id = ${orders.id} ORDER BY oi.item_no LIMIT 1)`,
  totalQuantity: sql<number>`(SELECT coalesce(sum(oi.quantity), 0)::int FROM ${orderItems} oi WHERE oi.order_id = ${orders.id})`,
  leadTimeBusinessDays: orders.leadTimeBusinessDays,
  remakeDueDate: sql<
    string | null
  >`(SELECT e.remake_due_date::text FROM ${orderStatusEvents} e WHERE e.order_id = ${orders.id} AND e.applied AND e.is_rollback AND e.fault = 'CUSTOMER' ORDER BY e.seq DESC LIMIT 1)`,
  statusOccurredAt: orders.statusOccurredAt,
};
const ENDED: ReadonlySet<(typeof orderStatus.enumValues)[number]> = new Set([
  'CANCELLED',
  'REJECTED',
  'SHIPPED',
]);
// 입금을 더 기다리지 않는 주문 상태. 미입금이어도 '기한 지남'으로 보이지 않는다
const PAYMENT_CLOSED: ReadonlySet<(typeof orderStatus.enumValues)[number]> =
  new Set(['CANCELLED', 'REJECTED']);
/**
 * 입금 기한과 지남 여부 (회원·직원 목록·상세). 저장 값이 없으면(칸이 생기기 전 주문)
 * 주문 생성과 같은 규칙으로 계산한다. 기한 날짜 당일까지는 지나지 않은 것으로 본다
 */
function paymentDue(
  row: {
    paymentDueDate: string | null;
    kstToday: string;
    createdAt: Date;
    status: (typeof orderStatus.enumValues)[number];
    paymentStatus: (typeof paymentStatus.enumValues)[number];
  },
  holidays: string[],
) {
  const due =
    row.paymentDueDate ?? paymentDueDate(kstDate(row.createdAt), holidays);
  return {
    paymentDueDate: due,
    paymentOverdue:
      row.paymentStatus === 'UNPAID' &&
      !PAYMENT_CLOSED.has(row.status) &&
      row.kstToday > due,
  };
}
const productionItems = {
  itemNo: orderItems.itemNo,
  materialCode: orderItems.materialCode,
  quantity: orderItems.quantity,
  layerHeightMm: orderItems.layerHeightMm,
  finishCodes: orderItems.finishCodes,
  orientation: orderItems.orientation,
  requestedDueDate: dateText(orderItems.requestedDueDate),
  remakeCount: orderItems.remakeCount,
  acknowledgedWarnRules: orderItems.acknowledgedWarnRules,
  externalRef: orderItems.externalRef,
};
const memberItems = {
  ...productionItems,
  // 고객이 주문 상세에서 파일 이름을 바꿀 때(PATCH /files/{fileId}, 4차 QA 8번),
  // 운영자 화면이 3D 미리보기(GET /files/{fileId}/download-url)를 열 때 쓴다. MES에는 파일 정보를 주지 않는다
  fileId: uploadedFiles.publicId,
  fileName: uploadedFiles.originalName,
  unitPrice: orderItems.unitPriceKrw,
  quantityDiscountRate: orderItems.quantityDiscountRate,
  lineFixedCost: orderItems.lineFixedCostKrw,
  lineTotal: orderItems.lineTotalKrw,
  currency: orderItems.currency,
};
const eventProjection = {
  seq: orderStatusEvents.seq,
  fromStatus: orderStatusEvents.fromStatus,
  toStatus: orderStatusEvents.toStatus,
  applied: orderStatusEvents.applied,
  notAppliedReason: orderStatusEvents.notAppliedReason,
  isRollback: orderStatusEvents.isRollback,
  rollbackItemNos: orderStatusEvents.rollbackItemNos,
  source: orderStatusEvents.source,
  occurredAt: orderStatusEvents.occurredAt,
  recordedAt: orderStatusEvents.recordedAt,
};

/** 사용자·서비스의 조회 범위를 모든 읽기 쿼리에 적용한다. */
/** 희망 납기를 비운 주문의 기본 납기(저장하지 않음). 리드타임이 없으면 null */
async function defaultDueDate(
  tx: Tx,
  row: { createdAt: Date; leadTimeBusinessDays: number | null },
): Promise<string | null> {
  if (row.leadTimeBusinessDays === null) return null;
  return expectedDueDate(
    kstDate(row.createdAt),
    row.leadTimeBusinessDays,
    await calendarHolidays(tx, 'lenient'),
  );
}

@Injectable()
export class OrderQueryService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly authentication: OrderAuthentication,
    @Optional() private readonly serviceTokens?: ServiceTokenAuthenticator,
    // OrdersModule 단독 구성(테스트)에는 없다 → 출력용 파일만 503
    @Optional() private readonly storage?: ObjectStorage,
    // 단독 구성에는 ConfigModule도 없다 → PDF 공급자 줄만 빠진다
    @Optional() private readonly config?: ConfigService,
  ) {}

  private async actor(request: Request): Promise<ReadActor> {
    if (
      request.headers.authorization?.startsWith(
        `Bearer ${SERVICE_TOKEN_PREFIX}`,
      )
    ) {
      if (!this.serviceTokens)
        throw new ApiError(
          HttpStatus.UNAUTHORIZED,
          'UNAUTHORIZED',
          '인증이 필요합니다',
        );
      const client = await this.serviceTokens.authenticate(request);
      if (!client.scopes.includes('PRODUCTION_READ'))
        throw new ApiError(
          HttpStatus.FORBIDDEN,
          'FORBIDDEN',
          '제작 조회 권한이 없습니다',
        );
      return { kind: 'SERVICE' };
    }
    return this.userActor(request);
  }

  private async userActor(request: Request) {
    const user = await this.authentication.authenticate(request);
    if (!['CUSTOMER', 'OPERATOR', 'ADMIN'].includes(user.role))
      throw new ApiError(
        HttpStatus.FORBIDDEN,
        'FORBIDDEN',
        '조회 권한이 없습니다',
      );
    return { kind: 'USER', user } as const;
  }

  private scope(actor: ReadActor): SQL | undefined {
    if (actor.kind === 'SERVICE') return isNotNull(orders.productionStartedAt);
    if (actor.user.role === 'CUSTOMER')
      return eq(orders.customerId, actor.user.userId);
    return undefined;
  }

  private filters(actor: ReadActor, query: OrderListQuery) {
    const staff = actor.kind === 'USER' && actor.user.role !== 'CUSTOMER';
    return and(
      this.scope(actor),
      this.statusFilter(staff, query),
      this.paymentFilter(actor, query.paymentStatus),
      ...this.dateFilters(query),
      this.dueFilter(query.due ?? (staff ? 'UPCOMING' : 'ALL')),
      this.searchFilter(query.q, actor.kind === 'USER'),
      this.emailFilter(staff, query.email),
    );
  }

  private emailFilter(staff: boolean, email: string | undefined) {
    if (email === undefined) return undefined;
    if (!staff)
      throw new ApiError(
        HttpStatus.FORBIDDEN,
        'FORBIDDEN',
        '고객 이메일 검색은 직원 전용입니다',
      );
    // 사용자 입력의 LIKE 메타 문자는 문자 그대로 찾고, 끝에만 접두어 검색용 %를 붙인다.
    const prefix = email
      .replaceAll('!', '!!')
      .replaceAll('%', '!%')
      .replaceAll('_', '!_');
    return sql`${users.email} LIKE ${prefix + '%'} ESCAPE '!'`;
  }

  private statusFilter(staff: boolean, query: OrderListQuery) {
    if (query.status && query.status !== 'ALL')
      return eq(orders.status, query.status);
    if (!query.status && staff) return inArray(orders.status, pendingStatuses);
    return undefined;
  }

  private paymentFilter(
    actor: ReadActor,
    status: OrderListQuery['paymentStatus'],
  ) {
    if (!status) return undefined;
    // MES 응답에 없는 결제 조건으로 금융 정보를 추론하지 못하게 한다.
    if (actor.kind === 'SERVICE')
      throw new ApiError(
        HttpStatus.FORBIDDEN,
        'FORBIDDEN',
        '결제 조건은 회원 전용입니다',
      );
    return eq(orders.paymentStatus, status);
  }

  private dateFilters(query: OrderListQuery) {
    return [
      query.from
        ? gte(orders.createdAt, new Date(`${query.from}T00:00:00+09:00`))
        : undefined,
      query.to
        ? lt(
            orders.createdAt,
            new Date(
              new Date(`${query.to}T00:00:00+09:00`).getTime() + 86400000,
            ),
          )
        : undefined,
    ];
  }

  private dueFilter(due: NonNullable<OrderListQuery['due']>) {
    if (due === 'UPCOMING')
      return or(
        sql`${quoteRevisions.requestedDueDate} >= ${today}`,
        isNull(quoteRevisions.requestedDueDate),
      );
    if (due === 'OVERDUE')
      return sql`${quoteRevisions.requestedDueDate} < ${today}`;
    if (due === 'UNSPECIFIED') return isNull(quoteRevisions.requestedDueDate);
    return undefined;
  }

  /** 주문 번호·품목 번호. 회원·직원은 품목 파일 이름도 찾는다 (MES 응답에는 파일 이름이 없다, S15P31D110-286) */
  private searchFilter(q: string | undefined, byFileName: boolean) {
    if (!q) return undefined;
    // shortcut: 부분 일치라 인덱스를 쓰지 못한다. 주문이 수만 건을 넘으면 pg_trgm 인덱스 검토
    return or(
      sql`strpos(lower(${orders.orderNo}), lower(${q})) > 0`,
      exists(
        this.db
          .select({ one: sql`1` })
          .from(orderItems)
          .where(
            and(
              eq(orderItems.orderId, orders.id),
              sql`strpos(lower(${orderItems.itemNo}), lower(${q})) > 0`,
            ),
          ),
      ),
      byFileName
        ? exists(
            this.db
              .select({ one: sql`1` })
              .from(orderItems)
              .innerJoin(uploadedFiles, eq(uploadedFiles.id, orderItems.fileId))
              .where(
                and(
                  eq(orderItems.orderId, orders.id),
                  sql`strpos(lower(${uploadedFiles.originalName}), lower(${q})) > 0`,
                ),
              ),
          )
        : undefined,
    );
  }

  /** 목록 한 줄의 예상 납기·출고 시각 (08). 상세 화면(order-detail.ts)과 같은 우선순위 */
  private dueOf(
    row: {
      status: (typeof orderStatus.enumValues)[number];
      createdAt: Date;
      leadTimeBusinessDays: number | null;
      remakeDueDate: string | null;
      statusOccurredAt: Date | null;
    },
    holidays: string[],
  ) {
    const shippedAt =
      row.status === 'SHIPPED' ? timestamp(row.statusOccurredAt) : null;
    if (ENDED.has(row.status)) return { expectedDueDate: null, shippedAt };
    if (row.remakeDueDate)
      return { expectedDueDate: row.remakeDueDate, shippedAt };
    const days = row.leadTimeBusinessDays;
    return {
      expectedDueDate:
        days === null
          ? null
          : expectedDueDate(kstDate(row.createdAt), days, holidays),
      shippedAt,
    };
  }

  async list(request: Request, input: unknown) {
    const actor = await this.actor(request);
    const query = parseBody(orderListQuerySchema, input);
    const staff = actor.kind === 'USER' && actor.user.role !== 'CUSTOMER';
    const sort = staff
      ? [
          sql`${quoteRevisions.requestedDueDate} ASC NULLS LAST`,
          asc(orders.createdAt),
          asc(orders.orderNo),
        ]
      : [desc(orders.createdAt), desc(orders.orderNo)];
    const match = this.filters(actor, query);
    return this.db.transaction(
      async (tx) => {
        // 주문마다 고객이 정확히 한 명이라 users 조인은 행 수를 바꾸지 않는다(이메일 검색이 쓴다)
        const paged = <Q extends PgSelect>(pageQuery: Q) =>
          pageQuery
            .where(match)
            .orderBy(...sort)
            .limit(query.size)
            .offset((query.page - 1) * query.size);
        let items: unknown[];
        if (actor.kind === 'SERVICE')
          items = (
            await paged(
              tx
                .select(baseSummary)
                .from(orders)
                .innerJoin(
                  quoteRevisions,
                  eq(quoteRevisions.id, orders.quoteRevisionId),
                )
                .innerJoin(users, eq(users.id, orders.customerId))
                .$dynamic(),
            )
          ).map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
        else {
          // 목록은 조회라 달력 설정이 없어도 막지 않고 주말만 뺀다
          const holidays = await calendarHolidays(tx, 'lenient');
          const rows = await paged(
            tx
              .select({ ...memberSummary, ...memberListExtras })
              .from(orders)
              .innerJoin(
                quoteRevisions,
                eq(quoteRevisions.id, orders.quoteRevisionId),
              )
              .innerJoin(users, eq(users.id, orders.customerId))
              .$dynamic(),
          );
          items = rows.map(
            ({
              total,
              vat,
              leadTimeBusinessDays,
              remakeDueDate,
              statusOccurredAt,
              paymentDueDate,
              kstToday,
              ...row
            }) => ({
              ...row,
              createdAt: row.createdAt.toISOString(),
              chargeAmount: chargeAmount(Number(total), Number(vat)),
              ...paymentDue(
                {
                  paymentDueDate,
                  kstToday,
                  createdAt: row.createdAt,
                  status: row.status,
                  paymentStatus: row.paymentStatus,
                },
                holidays,
              ),
              ...this.dueOf(
                {
                  status: row.status,
                  createdAt: row.createdAt,
                  leadTimeBusinessDays,
                  remakeDueDate,
                  statusOccurredAt,
                },
                holidays,
              ),
            }),
          );
        }
        const countQuery = tx
          .select({ total: count() })
          .from(orders)
          .innerJoin(
            quoteRevisions,
            eq(quoteRevisions.id, orders.quoteRevisionId),
          )
          .$dynamic();
        const countSource = query.email
          ? countQuery.innerJoin(users, eq(users.id, orders.customerId))
          : countQuery;
        const [aggregate] = await countSource.where(match);
        return orderListResponseSchema.parse({
          items,
          page: query.page,
          size: query.size,
          total: aggregate?.total ?? 0,
        });
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  private async target(tx: Tx, actor: ReadActor, orderNo: string) {
    const [order] = await tx
      .select({ id: orders.id })
      .from(orders)
      .where(and(eq(orders.orderNo, orderNo), this.scope(actor)));
    if (!order)
      throw new ApiError(
        HttpStatus.NOT_FOUND,
        'NOT_FOUND',
        '주문을 찾을 수 없습니다',
      );
    return order;
  }

  async detail(request: Request, orderNo: string) {
    const actor = await this.actor(request);
    return this.db.transaction(
      async (tx) => {
        const order = await this.target(tx, actor, orderNo);
        if (actor.kind === 'SERVICE')
          return this.productionDetail(tx, order.id);
        return OrderQueryService.memberDetail(
          tx,
          order.id,
          actor.user.role !== 'CUSTOMER',
        );
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  /** 주문서 PDF (P1). 회원·직원 전용(외부 시스템 토큰은 다른 회원 API처럼 401), 직원도 고객용 값만 */
  async pdf(request: Request, orderNo: string) {
    const actor = await this.userActor(request);
    const { id } = await this.db.transaction(
      (tx) => this.target(tx, actor, orderNo),
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    return OrderQueryService.documentPdf(this.db, this.config, id);
  }

  /** 주문서 PDF 파일. 권한 확인은 부르는 쪽이 한다 (조회 API, 메일 첨부 S15P31D110-362) */
  static async documentPdf(
    db: Db,
    config: ConfigReader | undefined,
    orderId: string,
  ) {
    const { order, buyer, recipient, destination } = await db.transaction(
      async (tx) => {
        // 구매자 회원과 배송 수령인을 각각 표시한다 (5차 QA 17 팀 합의).
        const [owner] = await tx
          .select({ name: users.name, phone: users.phone })
          .from(orders)
          .innerJoin(users, eq(users.id, orders.customerId))
          .where(eq(orders.id, orderId));
        const order = await OrderQueryService.memberDetail(tx, orderId, false);
        return {
          order,
          buyer: recipientText(
            owner ? { recipientName: owner.name, phone: owner.phone } : null,
            null,
          ),
          recipient: recipientText(order.shipping, null),
          destination: destinationText(order.shipping),
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    const codes = orderCodes(order);
    const names = await loadMasterNames(db, codes.materials, codes.finishes);
    return {
      fileName: `order-${order.orderNo}.pdf`,
      body: await renderPdf(
        orderDocument(order, names, new Date(), {
          supplier: supplierFromEnv(config),
          buyer,
          recipient,
          destination,
        }),
      ),
    };
  }

  private async productionDetail(tx: Tx, id: string) {
    const [row] = await tx
      .select({
        ...baseSummary,
        statusOccurredAt: orders.statusOccurredAt,
        productionStartedAt: orders.productionStartedAt,
        printingStartedAt: orders.printingStartedAt,
        updatedAt: orders.updatedAt,
      })
      .from(orders)
      .innerJoin(quoteRevisions, eq(quoteRevisions.id, orders.quoteRevisionId))
      .where(eq(orders.id, id));
    if (!row) throw new Error('주문 스냅샷 없음');
    const items = await tx
      .select(productionItems)
      .from(orderItems)
      .where(eq(orderItems.orderId, id))
      .orderBy(asc(orderItems.itemNo));
    return orderDetailResponseSchema.parse({
      ...row,
      createdAt: timestamp(row.createdAt),
      updatedAt: timestamp(row.updatedAt),
      statusOccurredAt: timestamp(row.statusOccurredAt),
      productionStartedAt: timestamp(row.productionStartedAt),
      printingStartedAt: timestamp(row.printingStartedAt),
      unit: 'MM',
      items: items.map((item) => ({
        ...item,
        layerHeightMm: Number(item.layerHeightMm),
      })),
    });
  }

  private static async memberDetail(tx: Tx, id: string, staff: boolean) {
    const [row] = await tx
      .select({
        ...memberSummary,
        statusOccurredAt: orders.statusOccurredAt,
        productionStartedAt: orders.productionStartedAt,
        printingStartedAt: orders.printingStartedAt,
        updatedAt: orders.updatedAt,
        itemsTotal: orders.itemsTotalKrw,
        vatRate: orders.vatRate,
        leadTimeBusinessDays: orders.leadTimeBusinessDays,
        reviewFlags: orders.reviewFlags,
        dfmWarnAcknowledgedAt: orders.dfmWarnAcknowledgedAt,
        remakeChargeKrw: orders.remakeChargeKrw,
        remakeChargeVatKrw: orders.remakeChargeVatKrw,
        quoteNo: quotes.quoteNo,
        revisionNo: quoteRevisions.revisionNo,
        recipientName: orders.recipientName,
        recipientPhone: orders.recipientPhone,
        shippingPostalCode: orders.shippingPostalCode,
        shippingAddress1: orders.shippingAddress1,
        shippingAddress2: orders.shippingAddress2,
        shippingNote: orders.shippingNote,
        shippingPrivacyAgreedAt: orders.shippingPrivacyAgreedAt,
        statusNotifications: orders.statusNotifications,
        ...(staff
          ? {
              customer: {
                publicId: users.publicId,
                name: users.name,
                email: users.email,
                phone: users.phone,
              },
            }
          : {}),
      })
      .from(orders)
      .innerJoin(quoteRevisions, eq(quoteRevisions.id, orders.quoteRevisionId))
      .innerJoin(quotes, eq(quotes.id, orders.quoteId))
      .innerJoin(users, eq(users.id, orders.customerId))
      .where(eq(orders.id, id));
    if (!row) throw new Error('주문 스냅샷 없음');
    const items = await tx
      .select(memberItems)
      .from(orderItems)
      .innerJoin(uploadedFiles, eq(uploadedFiles.id, orderItems.fileId))
      .where(eq(orderItems.orderId, id))
      .orderBy(asc(orderItems.itemNo));
    const [paid] = await tx
      .select({
        total: sql<string>`coalesce(sum(${payments.amountKrw}), 0)::text`,
      })
      .from(payments)
      .where(
        and(
          eq(payments.orderId, id),
          eq(payments.purpose, 'REMAKE'),
          eq(payments.kind, 'PAYMENT'),
          eq(payments.status, 'SUCCEEDED'),
        ),
      );
    const [lastRemake] = await tx
      .select({ dueDate: dateText(orderStatusEvents.remakeDueDate) })
      .from(orderStatusEvents)
      .where(
        and(
          eq(orderStatusEvents.orderId, id),
          eq(orderStatusEvents.applied, true),
          eq(orderStatusEvents.isRollback, true),
          eq(orderStatusEvents.fault, 'CUSTOMER'),
        ),
      )
      .orderBy(desc(orderStatusEvents.seq))
      .limit(1);
    const {
      total,
      vat,
      quoteNo,
      revisionNo,
      remakeChargeKrw,
      remakeChargeVatKrw,
      recipientName,
      recipientPhone,
      shippingPostalCode,
      shippingAddress1,
      shippingAddress2,
      shippingNote,
      shippingPrivacyAgreedAt,
      statusNotifications,
      paymentDueDate,
      kstToday,
      ...base
    } = row;
    const paidKrw = Number(paid?.total ?? 0);
    // 저장된 입금 기한이 없는 옛 주문만 달력을 읽는다 (목록과 같이 설정이 없으면 주말만 뺀다)
    const payment = paymentDue(
      {
        paymentDueDate,
        kstToday,
        createdAt: row.createdAt,
        status: row.status,
        paymentStatus: row.paymentStatus,
      },
      paymentDueDate === null ? await calendarHolidays(tx, 'lenient') : [],
    );
    // 목록의 예상 납기(dueOf)와 같은 규칙. 희망 납기를 비운 주문의 기본 납기로 보인다(저장하지 않음, 5차 QA)
    const remakeDueDate = lastRemake?.dueDate ?? null;
    const expectedDue = ENDED.has(row.status)
      ? null
      : (remakeDueDate ?? (await defaultDueDate(tx, row)));
    return memberOrderDetailSchema.parse({
      ...base,
      ...payment,
      expectedDueDate: expectedDue,
      total,
      vat,
      chargeAmount: chargeAmount(total, vat),
      quote: { quoteNo, revisionNo },
      // 받는 분·연락처·우편번호·주소는 DB 제약으로 함께 있거나 함께 없다
      shipping:
        recipientName !== null &&
        recipientPhone !== null &&
        shippingPostalCode !== null &&
        shippingAddress1 !== null
          ? {
              recipientName,
              phone: recipientPhone,
              postalCode: shippingPostalCode,
              address1: shippingAddress1,
              address2: shippingAddress2,
              note: shippingNote,
            }
          : null,
      consents: {
        shippingPrivacyAgreedAt: timestamp(shippingPrivacyAgreedAt),
        statusNotifications,
      },
      vatRate: Number(row.vatRate),
      createdAt: timestamp(row.createdAt),
      updatedAt: timestamp(row.updatedAt),
      statusOccurredAt: timestamp(row.statusOccurredAt),
      productionStartedAt: timestamp(row.productionStartedAt),
      printingStartedAt: timestamp(row.printingStartedAt),
      dfmWarnAcknowledgedAt: timestamp(row.dfmWarnAcknowledgedAt),
      unit: 'MM',
      remakeCharge: {
        totalKrw: remakeChargeKrw,
        vatKrw: remakeChargeVatKrw,
        paidKrw,
        pending:
          BigInt(paid?.total ?? '0') <
          BigInt(remakeChargeKrw) + BigInt(remakeChargeVatKrw),
        dueDate: remakeDueDate,
      },
      items: items.map((item) => ({
        ...item,
        layerHeightMm: Number(item.layerHeightMm),
        quantityDiscountRate: Number(item.quantityDiscountRate),
      })),
    });
  }

  async events(request: Request, orderNo: string, input: unknown) {
    const actor = await this.actor(request);
    return this.db.transaction(
      async (tx) => {
        const order = await this.target(tx, actor, orderNo);
        const { page, size } = parseBody(orderEventQuerySchema, input);
        const match = and(
          eq(orderStatusEvents.orderId, order.id),
          actor.kind === 'SERVICE'
            ? sql`${orderStatusEvents.seq} >= (SELECT min(e.seq) FROM order_status_events e WHERE e.order_id = ${order.id} AND e.applied AND e.to_status = 'QUEUED')`
            : undefined,
        );
        const rows = await tx
          .select({
            ...eventProjection,
            ...(actor.kind === 'SERVICE'
              ? { reason: sql<null>`NULL` }
              : {
                  reason: orderStatusEvents.reason,
                  actorType: orderStatusEvents.actorType,
                  fault: orderStatusEvents.fault,
                  remakeChargeKrw: orderStatusEvents.remakeChargeKrw,
                  remakeDueDate: dateText(orderStatusEvents.remakeDueDate),
                }),
          })
          .from(orderStatusEvents)
          .where(match)
          .orderBy(asc(orderStatusEvents.seq))
          .limit(size)
          .offset((page - 1) * size);
        const [aggregate] = await tx
          .select({ total: count() })
          .from(orderStatusEvents)
          .where(match);
        return orderEventsResponseSchema.parse({
          items: rows.map((row) => ({
            ...row,
            occurredAt: row.occurredAt.toISOString(),
            recordedAt: row.recordedAt.toISOString(),
          })),
          page,
          size,
          total: aggregate?.total ?? 0,
        });
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  /** 출력용 파일 5분짜리 서명 GET URL. 직원·MES만, 제작 단계 주문만 (docs/api.md 7장, ERD 6.4) */
  async productionFile(request: Request, orderNo: string, itemNo: string) {
    const actor = await this.actor(request);
    if (actor.kind === 'USER' && actor.user.role === 'CUSTOMER')
      throw new ApiError(
        HttpStatus.FORBIDDEN,
        'FORBIDDEN',
        '출력용 파일은 직원·제작 시스템만 받을 수 있습니다',
      );
    const [row] = await this.db
      .select({
        orderStatus: orders.status,
        unit: uploadedFiles.unit,
        format: uploadedFiles.format,
        storageKey: uploadedFiles.storageKey,
        deletedAt: uploadedFiles.deletedAt,
        outputKey: meshAnalyses.outputStorageKey,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orders.id, orderItems.orderId))
      .innerJoin(uploadedFiles, eq(uploadedFiles.id, orderItems.fileId))
      .leftJoin(
        meshAnalyses,
        eq(meshAnalyses.id, orderItems.outputMeshAnalysisId),
      )
      .where(
        and(
          eq(orders.orderNo, orderNo),
          eq(orderItems.itemNo, itemNo),
          this.scope(actor),
        ),
      );
    if (!row)
      throw new ApiError(
        HttpStatus.NOT_FOUND,
        'NOT_FOUND',
        '주문 품목을 찾을 수 없습니다',
      );
    if (!productionStatuses.has(row.orderStatus))
      throw new ApiError(
        HttpStatus.CONFLICT,
        'ORDER_NOT_IN_PRODUCTION',
        '제작 단계의 주문이 아닙니다',
        { orderStatus: row.orderStatus },
      );
    // 원본 키가 없는 것도 주문 생성과 같이 삭제로 본다
    if (row.deletedAt || !row.storageKey) throw fileDeleted();
    const target = resolveProductionFile({
      unit: row.unit,
      storageKey: row.storageKey,
      outputStorageKey: row.outputKey,
    });
    if (!target) throw unitConversionRequired();
    if (!this.storage) throw new StorageUnavailableError();
    const expiresAt = new Date(Date.now() + SIGNED_URL_TTL_SECONDS * 1000);
    return productionFileResponseSchema.parse({
      url: await this.storage.presignGet(
        target.key,
        downloadOptions(target, row.format, itemNo),
      ),
      expiresAt: expiresAt.toISOString(),
      unit: 'MM',
    });
  }
}

/**
 * 내려받는 이름은 품목 번호 → MES에 고객 파일 이름을 주지 않는다.
 * 출력용 파일 형식은 워커가 정하므로 키의 확장자를 쓰고 내용을 해석하지 않는 형식으로 준다
 */
function downloadOptions(
  target: ProductionFile,
  format: FileFormat,
  itemNo: string,
) {
  return target.source === 'OUTPUT'
    ? {
        contentType: 'application/octet-stream',
        fileName: itemNo + posix.extname(target.key),
      }
    : {
        contentType: CONTENT_TYPES[format],
        fileName: `${itemNo}.${format.toLowerCase()}`,
      };
}
