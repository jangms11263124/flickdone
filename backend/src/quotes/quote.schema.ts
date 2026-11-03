import { z } from 'zod';
import {
  dfmRuleCode,
  dfmVerdict,
  orientation,
  quoteStatus,
} from '../db/schema';
import { quoteResponseSchema } from '../ai/quote-intake.schema';
import { pageResponse, paging } from '../orders/order-query.schema';

export const itemOptions = z.strictObject({
  itemNo: z.int().min(1).max(99),
  materialCode: z.string().min(1).max(32),
  quantity: z.int().min(1).max(10000),
  finishCodes: z.array(z.string().min(1).max(32)).max(20),
  layerHeightMm: z
    .number()
    .positive()
    .nullable()
    .optional()
    .describe('생략하거나 null이면 기본 두께. 저장된 두께를 이어받지 않음'),
});
export const estimateSchema = z.strictObject({
  items: z.array(itemOptions).max(99).optional(),
  requestedDueDate: z.iso
    .date()
    .nullable()
    .optional()
    .describe(
      '생략하면 저장된 희망 납기, null이면 희망 납기 없이 계산 (저장 안 함)',
    ),
});
export const finalizeSchema = z.strictObject({
  requestedDueDate: z.iso.date().nullable().optional(),
});
const checkSchema = z.strictObject({
  ruleCode: z.enum(dfmRuleCode.enumValues),
  verdict: z.enum(dfmVerdict.enumValues),
  measured: z.number().nullable(),
  threshold: z.number().nullable(),
  explanation: z.string(),
});
export const priceSchema = z.strictObject({
  unitPrice: z.number(),
  quantityDiscountRate: z.number(),
  lineFixedCost: z.number(),
  lineTotal: z.number(),
  materialCost: z.number().nullable().optional(),
  machineCost: z.number().nullable().optional(),
  finishCost: z.number().nullable().optional(),
  ragTimeFactor: z.number().nullable().optional(),
  ragMaterialFactor: z.number().nullable().optional(),
  cost: z.number().nullable().optional(),
  marginRate: z.number().nullable().optional(),
  margin: z.number().nullable().optional(),
});
export const resultItemSchema = z.strictObject({
  itemNo: z.int(),
  file: z.strictObject({ fileId: z.string(), name: z.string().nullable() }),
  analysis: z.strictObject({
    status: z.enum(['QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED']).nullable(),
  }),
  calcStatus: z.enum(['COMPUTED', 'NOT_COMPUTED']),
  pricingSource: z.enum(['ENGINE', 'MANUAL']).nullable(),
  options: z.strictObject({
    materialCode: z.string().nullable(),
    quantity: z.int().nullable(),
    finishCodes: z.array(z.string()),
    layerHeightMm: z.number().nullable(),
    orientation: z.enum(orientation.enumValues).nullable(),
  }),
  price: priceSchema.nullable(),
  leadTimeBusinessDays: z.int().nullable(),
  dfm: z.strictObject({
    verdict: z.enum(dfmVerdict.enumValues).nullable(),
    checks: z.array(checkSchema),
  }),
});
export const summarySchema = z.strictObject({
  itemsTotal: z.number(),
  total: z.number(),
  vat: z.number(),
  totalWithVat: z.number(),
  minimumOrderMet: z.boolean(),
  shortfallKrw: z.number(),
  leadTimeBusinessDays: z.int().nullable(),
  expectedDueDate: z.iso.date().nullable(),
  partial: z.boolean(),
});
export const estimateResponseSchema = z.strictObject({
  currency: z.literal('KRW'),
  items: z.array(resultItemSchema),
  summary: summarySchema,
  reviewRequired: z.boolean(),
  reviewItemNos: z.array(z.int()),
  reviewNotice: z.string().nullable(),
});
export const finalizedQuoteSchema = z.strictObject({
  quoteNo: z.string(),
  status: z.enum(quoteStatus.enumValues),
  currency: z.literal('KRW'),
  requestText: z.string().nullable(),
  customerNote: z.string().nullable(),
  requestedDueDate: z.iso.date().nullable(),
  expiresAt: z.iso.datetime().nullable(),
  revisionNo: z.int(),
  items: z.array(resultItemSchema),
  summary: summarySchema,
  review: z
    .strictObject({
      message: z.string(),
      expectedReplyAt: z.iso.datetime().nullable(),
      reviewItemNos: z.array(z.int()),
    })
    .nullable(),
});
export const quoteDetailSchema = z.union([
  quoteResponseSchema,
  finalizedQuoteSchema,
]);
export const finalizeResponseSchema = finalizedQuoteSchema.extend({
  status: z.enum(['QUOTED', 'IN_REVIEW']),
});
export const quoteListQuerySchema = z
  .object({ ...paging, status: z.enum(quoteStatus.enumValues).optional() })
  .refine((value) => Number.isSafeInteger((value.page - 1) * value.size), {
    path: ['page'],
    message: '페이지 범위가 너무 큽니다',
  });
export const quoteListResponseSchema = z.strictObject({
  items: z.array(
    z.strictObject({
      quoteNo: z.string(),
      status: z.enum(quoteStatus.enumValues),
      // 확정 전(DRAFT)은 null
      revisionNo: z.int().nullable(),
      itemsCount: z.int().nonnegative(),
      // 가격이 확정된 견적(QUOTED·ACCEPTED·EXPIRED)만. 공급가 + 부가세
      totalWithVat: z.int().nonnegative().nullable(),
      currency: z.literal('KRW'),
      expiresAt: z.iso.datetime().nullable(),
      createdAt: z.iso.datetime(),
    }),
  ),
  ...pageResponse,
});
export type EstimateCommand = z.infer<typeof estimateSchema>;
export type QuoteResultItem = z.infer<typeof resultItemSchema>;
export type QuoteSummary = z.infer<typeof summarySchema>;
export type FinalizedQuote = z.infer<typeof finalizedQuoteSchema>;
