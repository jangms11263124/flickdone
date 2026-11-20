import { z } from 'zod';
import {
  dfmRuleCode,
  dfmVerdict,
  explanationSource,
  orientation,
  quoteStatus,
  revisionCreatedByType,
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
  acceptReview: z
    .boolean()
    .optional()
    .describe('true면 결과가 운영자 검토(IN_REVIEW)여도 진행 (S15P31D110-286)'),
});
const revisionOptions = itemOptions.omit({ itemNo: true });
export const revisionSchema = z.strictObject({
  baseRevisionNo: z
    .int()
    .min(1)
    .describe('화면에 보이던 리비전. 최신이 아니면 409'),
  items: z
    .array(
      z.union([
        revisionOptions.extend({ itemNo: z.int().min(1).max(99) }),
        revisionOptions.extend({
          fileId: z.string().min(1).max(24).describe('새로 넣을 3D 파일'),
        }),
      ]),
    )
    .min(1)
    .max(99)
    .describe('원하는 품목 전체. 목록에 없는 기존 품목은 빠짐'),
  requestedDueDate: z.iso
    .date()
    .nullable()
    .optional()
    .describe('생략하면 저장된 희망 납기, null이면 희망 납기 없음'),
  acceptReview: z
    .boolean()
    .optional()
    .describe('true면 결과가 운영자 검토(IN_REVIEW)여도 진행'),
});
const checkSchema = z.strictObject({
  ruleCode: z.enum(dfmRuleCode.enumValues),
  verdict: z.enum(dfmVerdict.enumValues),
  measured: z.number().nullable(),
  threshold: z.number().nullable(),
  explanation: z.string(),
  explanationSource: z
    .enum(explanationSource.enumValues)
    .describe(
      'AI = 견적 확정 뒤 AI가 고객 언어로 바꾼 설명, DEFAULT = 규칙 기본 문구 (미리보기는 늘 DEFAULT)',
    ),
  ackRequired: z
    .boolean()
    .describe(
      '주문할 때 고객 동의가 필요한 경고면 true. WARN이어도 핀 없는 미세 피처 안내는 false, PASS·FAIL은 false',
    ),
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
/** 고객에게 보이는 운영자 확인 사유 코드. 화면에 알릴 것이 없는 내부 사유(키워드 · AI 해석 등)는 OTHER 하나로 접는다 */
export const CUSTOMER_REVIEW_CODES = [
  'DFM_FAIL',
  'MIN_WALL_UNCERTAIN',
  'ANALYSIS_FAILED',
  'COMPLEX_MODEL',
  'QUANTITY_LIMIT',
  'DUE_DATE_TOO_SHORT',
  'HIGH_AMOUNT',
  'MANUAL_PRICE_CHANGE',
  'OTHER',
] as const;
export const customerReviewReasonSchema = z
  .strictObject({
    code: z.enum(CUSTOMER_REVIEW_CODES),
    itemNo: z
      .int()
      .nullable()
      .describe('품목 사유면 품목 번호, 견적 전체 사유면 null'),
    ruleCode: z
      .enum(dfmRuleCode.enumValues)
      .nullable()
      .describe('DFM_FAIL이면 제작 어려움(FAIL) 규칙. 규칙을 모르면 null'),
    threshold: z
      .number()
      .nullable()
      .describe('DFM_FAIL 규칙의 기준값(MIN_WALL은 mm). 없으면 null'),
    limitKrw: z
      .int()
      .nullable()
      .describe('HIGH_AMOUNT의 검토 기준 금액(부가세 전, 이상). 그 밖은 null'),
  })
  .describe('운영자 확인 사유 (고객 화면 태그용)');
export type CustomerReviewReason = z.infer<typeof customerReviewReasonSchema>;

export const estimateResponseSchema = z.strictObject({
  currency: z.literal('KRW'),
  items: z.array(
    resultItemSchema.extend({
      itemTotalWithVat: z
        .int()
        .nullable()
        .describe(
          '이 품목만 견적 받을 때 합계(부가세 포함, 견적 합계와 같이 100원 반올림 뒤 부가세). 가격 없으면 null',
        ),
    }),
  ),
  summary: summarySchema,
  reviewRequired: z.boolean(),
  reviewItemNos: z.array(z.int()),
  reviewNotice: z.string().nullable(),
  reviewReasons: z.array(customerReviewReasonSchema),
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
  rejection: z
    .strictObject({
      reason: z
        .string()
        .describe('운영자가 적은 고객용 반려 사유 (반려 메일과 같음)'),
      rejectedAt: z.iso.datetime().describe('회신(반려) 시각'),
    })
    .nullable()
    .describe('REJECTED일 때만 (S15P31D110-286)'),
  timeline: z
    .strictObject({
      receivedAt: z.iso.datetime().describe('파일 접수 (견적을 만든 때)'),
      interpretedAt: z.iso
        .datetime()
        .nullable()
        .describe('이 차수 전 마지막 AI 해석. 해석을 쓰지 않았으면 null'),
      dfmCheckedAt: z.iso
        .datetime()
        .describe('이 차수의 DFM 검토·가격 계산 (리비전 저장 시각)'),
      reviewRequestedAt: z.iso
        .datetime()
        .nullable()
        .describe('운영자 검토 접수. 검토를 거치지 않았으면 null'),
      repliedAt: z.iso
        .datetime()
        .nullable()
        .describe(
          '운영자 회신(승인·조정·반려). 검토 중이거나 검토가 없으면 null',
        ),
    })
    .describe('06 진행 타임라인의 단계별 시각 (S15P31D110-286)'),
});
export const quoteDetailSchema = z.union([
  quoteResponseSchema,
  finalizedQuoteSchema,
]);
export const finalizeResponseSchema = finalizedQuoteSchema.extend({
  status: z.enum(['QUOTED', 'IN_REVIEW']),
});
export const ragMatchSchema = z.strictObject({
  historyNo: z.string(),
  rank: z.int(),
  similarity: z.number(),
  timeRatio: z.number(),
  materialRatio: z.number(),
  excluded: z.boolean().describe('계수에서 뺌 (불량·유사도 0 이하)'),
});
const revisionInfo = {
  revisionNo: z.int(),
  current: z.boolean(),
  createdByType: z.enum(revisionCreatedByType.enumValues),
  changeReason: z.string().nullable().describe('운영자 조정 사유'),
  createdAt: z.iso.datetime(),
};
export const revisionListSchema = z.strictObject({
  items: z.array(
    z.strictObject({
      ...revisionInfo,
      itemsCount: z.int(),
      totalWithVat: z.int().nullable().describe('가격 없는 품목이 있으면 null'),
    }),
  ),
});
export const revisionDetailSchema = z.strictObject({
  quoteNo: z.string(),
  ...revisionInfo,
  requestedDueDate: z.iso.date().nullable().describe('평가에 쓴 희망 납기'),
  currency: z.literal('KRW'),
  items: z.array(
    resultItemSchema.extend({
      ragMatches: z
        .array(ragMatchSchema)
        .optional()
        .describe('운영자·관리자만'),
    }),
  ),
  summary: summarySchema,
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
      fileNames: z.array(z.string().nullable()).optional(),
      // 가격이 확정된 견적(QUOTED·ACCEPTED·EXPIRED)만. 공급가 + 부가세
      totalWithVat: z.int().nonnegative().nullable(),
      currency: z.literal('KRW'),
      expiresAt: z.iso.datetime().nullable(),
      createdAt: z.iso.datetime(),
      orderNo: z
        .string()
        .nullable()
        .describe('이 견적으로 한 주문 (견적 1장은 주문 1번만). 없으면 null'),
    }),
  ),
  ...pageResponse,
});
export type EstimateCommand = z.infer<typeof estimateSchema>;
export type RevisionCommand = z.infer<typeof revisionSchema>;
export type RevisionDetail = z.infer<typeof revisionDetailSchema>;
export type QuoteResultItem = z.infer<typeof resultItemSchema>;
export type QuoteSummary = z.infer<typeof summarySchema>;
export type FinalizedQuote = z.infer<typeof finalizedQuoteSchema>;
