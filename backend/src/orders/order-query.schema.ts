import { z } from 'zod';
import { normalizeEmail } from '../auth/auth-crypto';
import {
  actorType,
  dfmRuleCode,
  eventSource,
  notAppliedReason,
  orderStatus,
  orientation,
  paymentStatus,
  remakeFault,
} from '../db/schema';

const pageInteger = z
  .string()
  .regex(/^[1-9]\d{0,15}$/)
  .transform(Number)
  .pipe(z.int().positive());
export const paging = {
  page: pageInteger.default(1),
  size: pageInteger.pipe(z.int().max(100)).default(20),
};
const calendarDate = z.iso
  .date()
  .refine((value) => !value.startsWith('0000'), '연도는 1 이상');

export const orderListQuerySchema = z
  .object({
    ...paging,
    status: z
      .union([z.enum(orderStatus.enumValues), z.literal('ALL')])
      .optional(),
    paymentStatus: z.enum(paymentStatus.enumValues).optional(),
    from: calendarDate.optional(),
    to: calendarDate.optional(),
    q: z.string().trim().max(128).optional(),
    email: z
      .string()
      .transform(normalizeEmail)
      .pipe(
        z
          .string()
          .min(1)
          .max(255)
          .regex(/^\S+$/, '검색어에 공백을 포함할 수 없습니다'),
      )
      .optional(),
    due: z.enum(['UPCOMING', 'OVERDUE', 'UNSPECIFIED', 'ALL']).optional(),
  })
  .superRefine((value, context) => {
    if (!Number.isSafeInteger((value.page - 1) * value.size))
      context.addIssue({
        code: 'custom',
        path: ['page'],
        message: '페이지 범위가 너무 큽니다',
      });
    if (value.from && value.to && value.from > value.to)
      context.addIssue({
        code: 'custom',
        path: ['to'],
        message: '종료일은 시작일 이상이어야 합니다',
      });
  });

export const orderEventQuerySchema = z
  .object(paging)
  .refine((value) => Number.isSafeInteger((value.page - 1) * value.size), {
    path: ['page'],
    message: '페이지 범위가 너무 큽니다',
  });

const money = z.int().nonnegative();
const timestamp = z.iso.datetime();
const productionSummary = {
  orderNo: z.string(),
  status: z.enum(orderStatus.enumValues),
  remakeCount: z.int().nonnegative(),
  requestedDueDate: z.iso.date().nullable(),
  itemsCount: z.int().nonnegative(),
  createdAt: timestamp,
};
const memberSummary = {
  ...productionSummary,
  paymentStatus: z.enum(paymentStatus.enumValues),
  chargeAmount: money,
  currency: z.string(),
  paymentDueDate: z.iso
    .date()
    .describe(
      '입금 기한(KST 날짜, 그날 23:59:59까지). 주문일 다음 영업일부터 세어 3영업일째 (정책 CALENDAR 휴일·주말 제외). 주문 때 저장한 값',
    ),
  paymentOverdue: z
    .boolean()
    .describe(
      '입금 기한 지남. paymentStatus가 UNPAID이고 취소·반려가 아니며 오늘(KST)이 기한보다 뒤일 때만 true. 표시용이며 자동 취소하지 않는다',
    ),
};
export const pageResponse = {
  page: z.int().positive(),
  size: z.int().min(1).max(100),
  total: z.int().nonnegative(),
};
// 회원·직원 목록에만 (08 목록 요약, S15P31D110-286). MES 목록·상세에는 넣지 않는다
const memberListSummary = {
  ...memberSummary,
  firstFileName: z
    .string()
    .nullable()
    .describe('품목 번호가 가장 작은 품목의 파일 이름'),
  totalQuantity: z.int().nonnegative().describe('품목 수량 합계'),
  expectedDueDate: z.iso
    .date()
    .nullable()
    .describe(
      '예상 납기(KST). 고객 귀책 재제작이 있으면 그 새 예상 납기, 아니면 주문일 + 리드타임 영업일. 취소·반려·출고면 null',
    ),
  shippedAt: timestamp
    .nullable()
    .describe('출고 시각. SHIPPED일 때만 (예상 납기 대신 보여 줌)'),
};
export const orderListResponseSchema = z.union([
  z.strictObject({
    items: z.array(z.strictObject(memberListSummary)),
    ...pageResponse,
  }),
  z.strictObject({
    items: z.array(z.strictObject(productionSummary)),
    ...pageResponse,
  }),
]);

const productionItem = {
  itemNo: z.string(),
  materialCode: z.string(),
  quantity: z.int().positive(),
  layerHeightMm: z.number().positive(),
  finishCodes: z.array(z.string()),
  orientation: z.enum(orientation.enumValues),
  requestedDueDate: z.iso.date().nullable(),
  remakeCount: z.int().nonnegative(),
  acknowledgedWarnRules: z.array(z.enum(dfmRuleCode.enumValues)),
  externalRef: z.string().nullable(),
};
const productionDetail = {
  ...productionSummary,
  statusOccurredAt: timestamp,
  productionStartedAt: timestamp.nullable(),
  printingStartedAt: timestamp.nullable(),
  updatedAt: timestamp,
  unit: z.literal('MM'),
};
/** 회원·직원이 보는 주문 상세 (고객정보는 직원만) */
export const memberOrderDetailSchema = z.strictObject({
  ...productionDetail,
  ...memberSummary,
  quote: z.strictObject({
    quoteNo: z.string(),
    revisionNo: z.int().positive(),
  }),
  itemsTotal: money,
  total: money,
  vat: money,
  vatRate: z.number().nonnegative(),
  leadTimeBusinessDays: z.int().nonnegative().nullable(),
  expectedDueDate: z.iso
    .date()
    .nullable()
    .describe(
      '예상 납기(KST, 저장하지 않고 조회 때 계산). 고객 귀책 재제작이 있으면 그 새 예상 납기, 아니면 주문일 + 리드타임 영업일. 취소·반려·출고면 null. 희망 납기를 비운 주문은 화면·주문서가 이 날짜를 기본 납기로 보인다(5차 QA)',
    ),
  reviewFlags: z.array(z.string()),
  dfmWarnAcknowledgedAt: timestamp.nullable(),
  shipping: z
    .strictObject({
      recipientName: z.string(),
      phone: z.string().describe('숫자만'),
      postalCode: z.string(),
      address1: z.string(),
      address2: z.string().nullable(),
      note: z.string().nullable().describe('배송 요청'),
    })
    .nullable()
    .describe(
      '05-3 받는 분·배송지 (S15P31D110-287). 주문 때 보내지 않았거나 탈퇴로 지워졌으면 null. MES 응답에는 없다',
    ),
  consents: z.strictObject({
    shippingPrivacyAgreedAt: timestamp
      .nullable()
      .describe('배송 개인정보 수집·이용 동의 시각'),
    statusNotifications: z
      .boolean()
      .describe(
        '진행 알림 메일 수신 (false면 출력 시작·제작 완료·출고 메일을 보내지 않음. 취소·반려·결제·환불 메일은 보냄)',
      ),
  }),
  remakeCharge: z.strictObject({
    totalKrw: money,
    vatKrw: money,
    paidKrw: money,
    pending: z.boolean(),
    dueDate: z.iso.date().nullable(),
  }),
  customer: z
    .strictObject({
      publicId: z.string(),
      name: z.string().nullable(),
      email: z.string(),
      phone: z.string().nullable(),
    })
    .optional(),
  items: z.array(
    z.strictObject({
      ...productionItem,
      fileId: z.string(),
      fileName: z.string().nullable(),
      unitPrice: money,
      quantityDiscountRate: z.number().nonnegative(),
      lineFixedCost: money,
      lineTotal: money,
      currency: z.string(),
    }),
  ),
});
export type MemberOrderDetail = z.infer<typeof memberOrderDetailSchema>;
export const orderDetailResponseSchema = z.union([
  memberOrderDetailSchema,
  z.strictObject({
    ...productionDetail,
    items: z.array(z.strictObject(productionItem)),
  }),
]);

const productionEvent = {
  seq: z.int().positive(),
  fromStatus: z.enum(orderStatus.enumValues).nullable(),
  toStatus: z.enum(orderStatus.enumValues),
  applied: z.boolean(),
  notAppliedReason: z.enum(notAppliedReason.enumValues).nullable(),
  isRollback: z.boolean(),
  rollbackItemNos: z.array(z.string()).nullable(),
  reason: z.string().nullable(),
  source: z.enum(eventSource.enumValues),
  occurredAt: timestamp,
  recordedAt: timestamp,
};
export const orderEventsResponseSchema = z.union([
  z.strictObject({
    items: z.array(
      z.strictObject({
        ...productionEvent,
        actorType: z.enum(actorType.enumValues),
        fault: z.enum(remakeFault.enumValues).nullable(),
        remakeChargeKrw: money.nullable(),
        remakeDueDate: z.iso.date().nullable(),
      }),
    ),
    ...pageResponse,
  }),
  z.strictObject({
    items: z.array(z.strictObject(productionEvent)),
    ...pageResponse,
  }),
]);

export const productionFileResponseSchema = z.strictObject({
  url: z.url(),
  expiresAt: z.iso.datetime(),
  unit: z.literal('MM'),
});

export type OrderListQuery = z.infer<typeof orderListQuerySchema>;
