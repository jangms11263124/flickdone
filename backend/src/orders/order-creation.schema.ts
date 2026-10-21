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
