import { z } from 'zod';
import { orderStatus } from '../db/schema';

export const orderRefundSchema = z.object({
  amountKrw: z.int().positive(),
  method: z.string().trim().min(1).max(40),
  refundedAt: z.iso.datetime(),
  memo: z.string().optional(),
});

export const orderRefundResponseSchema = z.strictObject({
  orderNo: z.string(),
  status: z.enum(orderStatus.enumValues),
  paymentStatus: z.literal('REFUNDED'),
  currency: z.string(),
  amountKrw: z.int().positive(),
  method: z.string(),
  refundedAt: z.iso.datetime(),
  confirmedAt: z.iso.datetime(),
});

export type CompleteOrderRefund = z.infer<typeof orderRefundSchema>;
export type OrderRefundCompleted = z.infer<typeof orderRefundResponseSchema>;
