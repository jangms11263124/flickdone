import { z } from 'zod';

export const optionPatchSchema = z.strictObject({
  materialCode: z.string().min(1).max(32).nullable().optional(),
  quantity: z.number().int().min(1).max(10000).nullable().optional(),
  finishCodes: z.array(z.string().min(1).max(32)).max(20).optional(),
  layerHeightMm: z.number().positive().nullable().optional(),
  requestedMaterialText: z.string().max(1000).nullable().optional(),
  requestedFinishText: z.string().max(1000).nullable().optional(),
});
export const itemCreateSchema = optionPatchSchema.extend({
  fileId: z.string().min(1).max(24),
});
export const itemFileSchema = itemCreateSchema.pick({ fileId: true });
export const quoteCreateSchema = z.strictObject({
  requestText: z.string().max(20000).optional(),
  customerNote: z.string().max(2000).optional(),
  requestedDueDate: z.iso.date().nullable().optional(),
  specFileId: z.string().min(1).max(24).optional(),
  items: z.array(itemCreateSchema).max(99).default([]),
});
/** 다시 견적 (api.md 7장). 품목 번호는 주문 품목 전체 번호(ORD-…-01), 생략하면 전 품목 */
export const reorderSchema = z.strictObject({
  itemNos: z
    .array(z.string().min(1).max(28))
    .min(1)
    .max(99)
    .refine((nos) => new Set(nos).size === nos.length, {
      message: '품목 번호가 중복됩니다',
    })
    .optional(),
});
export const commonPatchSchema = z.strictObject({
  // 사양서 교체(F1-04). null이면 뺀다. 이전 사양서는 삭제 처리된다
  specFileId: z.string().min(1).max(24).nullable().optional(),
  customerNote: z.string().max(2000).nullable().optional(),
  requestedDueDate: z.iso.date().nullable().optional(),
});
export const interpretSchema = z.strictObject({
  text: z.string().trim().min(1).max(20000),
});

const fieldsSchema = z.strictObject({
  materialCode: z.string().optional(),
  quantity: z.number().int().optional(),
  finishCodes: z.array(z.string()).optional(),
  layerHeightMm: z.number().optional(),
});
const evidenceSchema = z.record(
  z.string(),
  z.strictObject({ quote: z.string(), page: z.number().int().optional() }),
);
const nullableFieldsSchema = optionPatchSchema.omit({
  requestedMaterialText: true,
  requestedFinishText: true,
});
export const interpretResponseSchema = z.strictObject({
  items: z.array(
    z.strictObject({
      itemNo: z.number().int(),
      fields: fieldsSchema,
      evidence: evidenceSchema,
    }),
  ),
  common: z.strictObject({
    requestedDueDate: z.iso.date().optional(),
    evidence: evidenceSchema,
  }),
  missing: z.array(
    z.strictObject({
      itemNo: z.number().int(),
      field: z.enum(['quantity', 'materialCode']),
    }),
  ),
  conflicts: z.array(
    z.strictObject({
      itemNo: z.number().int().optional(),
      field: z.string(),
      message: z.string(),
      options: z.array(z.string()),
      choices: z.array(
        z.strictObject({ label: z.string(), fields: nullableFieldsSchema }),
      ),
    }),
  ),
  questions: z.array(z.string()),
  flaggedKeywords: z.array(z.string()),
  unboundCandidates: z.array(
    z.strictObject({
      candidateRef: z.string(),
      fileRef: z.string().nullable(),
      fields: fieldsSchema,
      evidence: evidenceSchema,
    }),
  ),
  manualInputRequired: z.boolean(),
  needsReview: z.boolean(),
  needs_review: z.boolean(),
  round: z.number().int(),
  baseVersion: z.string(),
  stale: z.boolean().optional(),
  roundLimitReached: z.boolean().optional(),
  specUnreviewed: z.boolean(),
});
const itemOptionsSchema = z.strictObject({
  materialCode: z.string().nullable(),
  quantity: z.number().int().nullable(),
  finishCodes: z.array(z.string()),
  layerHeightMm: z.number().nullable(),
});
export const quoteResponseSchema = z.strictObject({
  quoteNo: z.string(),
  status: z.string(),
  requestText: z.string().nullable(),
  customerNote: z.string().nullable(),
  requestedDueDate: z.iso.date().nullable(),
  needsReview: z.boolean(),
  baseVersion: z.string(),
  items: z.array(
    z.strictObject({
      itemNo: z.number().int(),
      file: z.strictObject({ fileId: z.string(), name: z.string() }),
      options: itemOptionsSchema,
      // 다시 견적으로 만든 품목의 원래 주문 옵션 (참고용, ERD 6.10). 그 밖에는 null
      draftOptions: itemOptionsSchema.nullable(),
    }),
  ),
  // 붙은 사양서 (S15P31D110-276). 없거나 삭제됐으면 null
  specFile: z
    .strictObject({
      fileId: z.string(),
      name: z.string().describe('파일 이름. 없으면 공개 id'),
      interpreted: z
        .boolean()
        .describe(
          '이 사양서로 성공한 해석이 있음. false면 견적 받기가 운영자 검토(KEYWORD)로 간다',
        ),
    })
    .nullable(),
  // 마지막 AI 해석 회차 상태 (S15P31D110-161). 해석 전이면 null. 질문은 개인정보를 가린 값
  interpretation: z
    .strictObject({
      round: z.number().int(),
      maxRounds: z.number().int().nullable(),
      questions: z.array(z.string()),
      manualInputRequired: z.boolean(),
      stale: z.boolean(),
      // 이 회차가 기준으로 한 견적 baseVersion. 지금 값과 다르면 질문이 낡았을 수 있다. 모르면 null
      baseVersion: z.string().nullable(),
      inProgress: z.boolean(),
      roundLimitReached: z.boolean(),
    })
    .nullable(),
});
export const addItemResponseSchema = z.strictObject({
  itemNo: z.number().int().min(1).max(99),
});
