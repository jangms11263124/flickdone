import { z } from 'zod';
import {
  aiCallKind,
  analysisFailureReason,
  analysisJobStatus,
  calcStatus,
  dfmRuleCode,
  dfmVerdict,
  explanationSource,
  fileFormat,
  fileStatus,
  lengthUnit,
  orientation,
  pricingSource,
  quoteStatus,
  reviewTaskStatus,
  revisionCreatedByType,
} from '../db/schema';
import { itemOptions, ragMatchSchema } from '../quotes/quote.schema';

/** 검토 큐 요청·응답 형식 (docs/api.md 6장). 응답 스키마는 문서용이자 e2e에서 실제 응답 확인용 */
const note = z.string().trim().min(1).max(2000);
const vector3Mm = z.tuple([z.number(), z.number(), z.number()]);

export const reviewTaskListQuerySchema = z.object({
  status: z.enum(reviewTaskStatus.enumValues).default('OPEN'),
  reason: z
    .string()
    .regex(/^[A-Z_]{1,40}$/)
    .optional()
    .describe('분기 사유 코드 (예: HIGH_AMOUNT)'),
  page: z.coerce.number().int().min(1).default(1),
  size: z.coerce.number().int().min(1).max(100).default(20),
});
export const approveBodySchema = z
  .strictObject({ note: note.optional() })
  .default({});
export const rejectBodySchema = z.strictObject({
  reason: note.describe('반려 사유'),
  note: note.optional(),
});
/** 품목 조정 (ERD 4.15). 목록에 없는 품목은 현재 옵션으로 다시 계산 */
export const adjustBodySchema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        itemNo: z.int().min(1).max(99),
        options: itemOptions
          .omit({ itemNo: true })
          .optional()
          .describe(
            '재질·수량·후공정 전체. 레이어 두께는 생략하거나 null이면 기본값',
          ),
        unitPrice: z
          .int()
          .min(1)
          .max(100_000_000) // 품목 하나 단가 1억 원. DB integer 한계 대신 운영 상한 (S15P31D110-391)
          .optional()
          .describe('최종 개당 단가 → MANUAL (수량 할인 없음)'),
        leadTimeBusinessDays: z
          .int()
          .min(1)
          .max(365)
          .optional()
          .describe('납기(영업일). 계산하지 못한 품목만'),
        orientation: z
          .enum(orientation.enumValues)
          .optional()
          .describe('출력 방향. 계산하지 못한 품목만'),
      }),
    )
    .max(99),
  reason: note.describe('조정 사유 (고객 이메일에 나감)'),
  note: note.optional().describe('운영자 메모 (고객에게 보이지 않음)'),
});
export type AdjustInput = z.infer<typeof adjustBodySchema>;

const reason = z.strictObject({
  code: z.string(),
  detail: z
    .string()
    .optional()
    .describe(
      '사유 근거 한 줄(운영자용). 상세 응답의 형상 사유(MIN_WALL_UNCERTAIN · DFM_FAIL · ANALYSIS_FAILED) 품목만, 근거가 없으면 생략',
    ),
  itemNo: z.int().optional().describe('품목 사유만'),
});
const taskStatus = z.enum(reviewTaskStatus.enumValues);
const datetime = z.iso.datetime();

export const reviewTaskListResponseSchema = z.strictObject({
  items: z.array(
    z.strictObject({
      taskId: z.string(),
      quoteNo: z.string(),
      status: taskStatus,
      reasonCodes: z.array(z.string()),
      reviewItemNos: z.array(z.int()),
      total: z.int().nullable().describe('견적서 합계 (공급가)'),
      expectedReplyAt: datetime.nullable(),
      createdAt: datetime,
    }),
  ),
  page: z.int(),
  size: z.int(),
  total: z.int(),
});

const price = z
  .strictObject({
    unitPrice: z.int(),
    quantityDiscountRate: z.number().nullable(),
    lineFixedCost: z.int().nullable(),
    lineTotal: z.int(),
    materialCost: z.int().nullable(),
    machineCost: z.int().nullable(),
    finishCost: z.int().nullable(),
    ragTimeFactor: z.number().nullable(),
    ragMaterialFactor: z.number().nullable(),
    cost: z.int().nullable(),
    marginRate: z.number().nullable(),
    margin: z.int().nullable(),
  })
  .describe(
    '운영자용: 원가·마진·RAG 계수 포함. MANUAL 단가면 원가 항목은 null',
  );

export const reviewTaskDetailResponseSchema = z.strictObject({
  taskId: z.string(),
  status: taskStatus,
  reasons: z.array(reason),
  expectedReplyAt: datetime.nullable(),
  createdAt: datetime,
  resolvedAt: datetime.nullable(),
  resolutionNote: z.string().nullable(),
  rejectionReason: z.string().nullable(),
  quote: z.strictObject({
    quoteNo: z.string(),
    status: z.enum(quoteStatus.enumValues),
    customer: z
      .strictObject({
        userId: z.string(),
        name: z.string().nullable(),
        email: z.string(),
      })
      .nullable()
      .describe('비회원 견적이면 null'),
    requestText: z.string().nullable(),
    customerNote: z.string().nullable(),
    specFile: z
      .strictObject({
        fileId: z.string(),
        name: z.string().nullable(),
        format: z.enum(fileFormat.enumValues),
        deleted: z.boolean(),
      })
      .nullable(),
    needsReview: z.boolean(),
  }),
  revision: z.strictObject({
    revisionNo: z.int(),
    createdByType: z.enum(revisionCreatedByType.enumValues),
    requestedDueDate: z.iso.date().nullable(),
  }),
  items: z.array(
    z.strictObject({
      itemNo: z.int(),
      file: z.strictObject({
        fileId: z.string(),
        name: z.string().nullable(),
        unit: z.enum(lengthUnit.enumValues),
        status: z.enum(fileStatus.enumValues),
        deleted: z.boolean().describe('원본 삭제됨 → 승인 불가'),
      }),
      analysis: z
        .strictObject({
          status: z.enum(analysisJobStatus.enumValues),
          failureReason: z.enum(analysisFailureReason.enumValues).nullable(),
          error: z.string().nullable(),
        })
        .nullable()
        .describe('파일의 가장 최근 분석 작업'),
      adjustmentMode: z
        .enum(['ENGINE', 'MANUAL', 'ANALYZING'])
        .nullable()
        .optional()
        .describe(
          '현재 품목 조정에 필요한 분석 상태. 대상이 아니거나 활성 정책이 없으면 null',
        ),
      analysisUpdateAvailable: z
        .boolean()
        .optional()
        .describe(
          '현재 조정에서 리비전에 기록된 것과 다른 분석 결과를 반영할 수 있는지',
        ),
      calcStatus: z.enum(calcStatus.enumValues),
      pricingSource: z.enum(pricingSource.enumValues).nullable(),
      options: z.strictObject({
        materialCode: z.string().nullable(),
        layerHeightMm: z.number().nullable(),
        quantity: z.int().nullable(),
        finishCodes: z.array(z.string()),
        orientation: z.enum(orientation.enumValues).nullable(),
      }),
      requestedMaterialText: z.string().nullable(),
      requestedFinishText: z.string().nullable(),
      price: price.nullable().describe('가격 없는 품목은 null'),
      leadTimeBusinessDays: z.int().nullable(),
      dfm: z.strictObject({
        verdict: z.enum(dfmVerdict.enumValues).nullable(),
        checks: z.array(
          z.strictObject({
            ruleCode: z.enum(dfmRuleCode.enumValues),
            verdict: z.enum(dfmVerdict.enumValues),
            measured: z.number().nullable(),
            threshold: z.number().nullable(),
            explanation: z.string().nullable(),
            explanationSource: z.enum(explanationSource.enumValues),
          }),
        ),
      }),
      ragMatches: z.array(ragMatchSchema),
      wallExcludedObservation: z
        .strictObject({
          minimumMm: z.number().describe('측정에서 제외한 최소 거리(mm)'),
          pointMm: vector3Mm.describe('출발 면 위의 점'),
          hitPointMm: vector3Mm.describe('맞은 면 위의 점'),
        })
        .nullable()
        .describe(
          '벽 두께 측정에서 제외한 짧은 거리(마주 보지 않는 면까지)와 위치. 판정에 쓰지 않는 운영자 확인용 근거. 좌표는 계산에 쓴 분석 메시 mm 기준(원본 × 단위, 이동·회전 없음). 기록이 없으면 null',
        ),
      meshErrors: z
        .strictObject({
          boundaryEdgeCount: z.int().describe('면 하나에만 붙은 모서리 수'),
          holeCount: z.int().describe('열린 구멍 수(열린 모서리 묶음)'),
          nonManifoldEdgeCount: z
            .int()
            .describe('면 세 개 이상이 함께 쓰는 모서리 수'),
          nonManifoldVertexCount: z.int().describe('잘못 이어진 꼭짓점 수'),
          selfIntersection: z
            .enum(['FOUND', 'NONE', 'NOT_CHECKED'])
            .describe('교차 면: 있음 · 끝까지 찾았고 없음 · 확인 못 함'),
          selfIntersectionPointMm: vector3Mm
            .nullable()
            .describe('FOUND일 때 처음 확인한 교차 면의 중심(분석 메시 mm)'),
        })
        .nullable()
        .describe(
          '계산에 쓴 분석 결과의 메시 오류 개수(docs/ai/422). 판정에 쓰지 않는 운영자 확인용. 저장 전 분석이면 null',
        ),
    }),
  ),
  summary: z.strictObject({
    itemsTotal: z.int().nullable(),
    total: z.int().nullable(),
    vat: z.int().nullable(),
    totalWithVat: z.int().nullable(),
    leadTimeBusinessDays: z.int().nullable(),
    dfmVerdict: z.enum(dfmVerdict.enumValues).nullable(),
  }),
  aiCalls: z.array(
    z.strictObject({
      kind: z.enum(aiCallKind.enumValues),
      round: z.int().nullable(),
      attemptNo: z.int().nullable(),
      model: z.string().nullable(),
      promptVersion: z.string().nullable(),
      schemaValid: z.boolean().nullable(),
      latencyMs: z.int().nullable(),
      error: z.string().nullable(),
      result: z.record(z.string(), z.unknown()).nullable(),
      createdAt: datetime,
    }),
  ),
});

export const reviewResolutionResponseSchema = z.strictObject({
  taskId: z.string(),
  status: taskStatus,
  quote: z.strictObject({
    quoteNo: z.string(),
    status: z.enum(quoteStatus.enumValues),
    expiresAt: datetime.nullable().describe('승인·조정이면 지금 + 유효기간'),
  }),
});
