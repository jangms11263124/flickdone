import { z } from 'zod';

// 소유 확인에 필요한 식별자만 먼저 검사한다. 나머지 본문은 멱등성 조회 뒤 검증한다.
export const orderQuoteTargetSchema = z.object({
  quoteNo: z
    .string()
    .max(20)
    .regex(/^Q-\d{6}-\d{4,}$/),
});

export const orderCreationSchema = orderQuoteTargetSchema.extend({
  revisionNo: z.int().min(1).max(2147483647),
  acknowledgeDfmWarnings: z.boolean().optional(),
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
