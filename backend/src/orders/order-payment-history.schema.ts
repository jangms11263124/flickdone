import { z } from 'zod';
import { paymentKind, paymentPurpose, paymentResult } from '../db/schema';

const positiveQueryInteger = z
  .string()
  .regex(/^[1-9]\d*$/, '1 이상의 정수')
  .transform(Number)
  .pipe(z.int().positive());

export const orderPaymentHistoryQuerySchema = z
  .object({
    page: positiveQueryInteger.default(1),
    size: positiveQueryInteger.pipe(z.int().max(100)).default(20),
  })
  .refine((query) => Number.isSafeInteger((query.page - 1) * query.size), {
    path: ['page'],
    message: '페이지 범위가 너무 큽니다',
  });

const historyItem = z.strictObject({
  kind: z.enum(paymentKind.enumValues),
  purpose: z.enum(paymentPurpose.enumValues),
  status: z.enum(paymentResult.enumValues),
  method: z.string().nullable(),
  amountKrw: z.int().min(0),
  currency: z.string(),
  occurredAt: z.iso.datetime(),
  createdAt: z.iso.datetime(),
  // 운영자 기록용 메모는 직원 응답에만 존재한다. 고객에게는 키 자체를 보내지 않는다.
  memo: z.string().nullable().optional(),
});

export const orderPaymentHistoryResponseSchema = z.strictObject({
  items: z.array(historyItem),
  page: z.int().positive(),
  size: z.int().min(1).max(100),
  total: z.int().min(0),
});

export type OrderPaymentHistory = z.infer<
  typeof orderPaymentHistoryResponseSchema
>;
