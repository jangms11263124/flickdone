import { z } from 'zod';
import { orderStatus } from '../db/schema';

export const orderPaymentSchema = z.object({
  amountKrw: z.int().positive(),
  method: z.string().trim().min(1).max(40),
  paidAt: z.iso.datetime(),
  // 재제작 추가 청구는 해당 업무에서 이 경로에 연결한다.
  purpose: z.literal('ORDER').default('ORDER'),
  memo: z.string().optional(),
});

export const orderPaymentResponseSchema = z.strictObject({
  orderNo: z.string(),
  status: z.enum(orderStatus.enumValues),
  paymentStatus: z.literal('PAID'),
  currency: z.string(),
  amountKrw: z.int().positive(),
  method: z.string(),
  paidAt: z.iso.datetime(),
  confirmedAt: z.iso.datetime(),
});

export type ConfirmOrderPayment = z.infer<typeof orderPaymentSchema>;
export type OrderPaymentConfirmed = z.infer<typeof orderPaymentResponseSchema>;
