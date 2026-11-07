import { z } from 'zod';

// 소유 확인에 필요한 식별자만 먼저 검사한다. 나머지 본문은 멱등성 조회 뒤 검증한다.
export const orderQuoteTargetSchema = z.object({
  quoteNo: z
    .string()
    .max(20)
    .regex(/^Q-\d{6}-\d{4,}$/),
});

const text = (max: number) => z.string().trim().min(1).max(max);

/** 05-3 받는 분·배송지 (S15P31D110-287). 지금은 선택이고 FE 05-3이 붙으면 필수로 바꾼다 */
export const orderShippingSchema = z.strictObject({
  recipientName: text(50).describe('받는 분'),
  phone: z
    .string()
    .trim()
    .regex(/^0\d{1,2}-?\d{3,4}-?\d{4}$/, '전화번호 형식이 아닙니다')
    .transform((value) => value.replaceAll('-', ''))
    .describe('받는 분 연락처. 하이픈은 지우고 숫자만 저장'),
  postalCode: z
    .string()
    .regex(/^\d{5}$/, '우편번호는 숫자 5자리입니다')
    .describe('우편번호(5자리)'),
  address1: text(200).describe('기본 주소'),
  address2: text(200).optional().describe('상세 주소'),
  note: text(200).optional().describe('배송 요청'),
});

export const orderConsentsSchema = z.strictObject({
  shippingPrivacy: z
    .boolean()
    .optional()
    .describe('배송 개인정보 수집·이용 동의. shipping을 보내면 true여야 한다'),
  statusNotifications: z
    .boolean()
    .optional()
    .describe(
      '진행 알림(출력·완료·출고·취소·반려) 메일 수신. 생략하면 true. 결제·환불 메일은 이 값과 상관없이 보낸다',
    ),
});

export const orderCreationSchema = orderQuoteTargetSchema
  .extend({
    revisionNo: z.int().min(1).max(2147483647),
    acknowledgeDfmWarnings: z.boolean().optional(),
    shipping: orderShippingSchema.optional(),
    consents: orderConsentsSchema.optional(),
  })
  .superRefine((value, context) => {
    if (value.shipping && value.consents?.shippingPrivacy !== true)
      context.addIssue({
        code: 'custom',
        path: ['consents', 'shippingPrivacy'],
        message: '배송 정보를 보내려면 개인정보 수집·이용에 동의해야 합니다',
      });
  });

export type CreateOrderCommand = z.infer<typeof orderCreationSchema>;

export const orderCreatedResponseSchema = z.strictObject({
  orderNo: z.string(),
  status: z.literal('RECEIVED'),
  paymentStatus: z.literal('UNPAID'),
  currency: z.string(),
  quote: z.strictObject({ quoteNo: z.string(), revisionNo: z.int() }),
  items: z.array(
    z.strictObject({
      itemNo: z.string(),
      fileName: z.string().nullable(),
      materialCode: z.string(),
      quantity: z.int(),
      lineTotal: z.int(),
    }),
  ),
  itemsTotal: z.int(),
  total: z.int(),
  vat: z.int(),
  chargeAmount: z.int(),
  reviewFlags: z.array(z.string()),
  leadTimeBusinessDays: z.int(),
});

export type OrderCreated = z.infer<typeof orderCreatedResponseSchema>;
