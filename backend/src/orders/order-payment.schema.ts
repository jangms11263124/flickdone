import { z } from 'zod';
import { orderStatus, paymentPurpose } from '../db/schema';

export const orderPaymentSchema = z.object({
  amountKrw: z.int().positive(),
  method: z.string().trim().min(1).max(40),
  paidAt: z.iso.datetime(),
  // REMAKE = 고객 귀책 재제작 추가 청구 입금 (api.md 8장)
  purpose: z.enum(paymentPurpose.enumValues).default('ORDER'),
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
