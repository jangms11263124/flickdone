import type {
  analysisJobs,
  meshAnalyses,
  quoteItems,
  uploadedFiles,
} from '../db/schema';
import { ApiError } from '../common/api-error';
import { isComplexFailure } from '../dfm/complex-model';
import { evaluateMeshAnalysis } from '../dfm/mesh-analysis-adapter';
import type { DfmEvaluationOptions } from '../dfm/measurement-status.schema';
import {
  bboxSchema,
  dfmMeasurementsSchema,
  orientationsSchema,
} from '../dfm/dfm.schema';
import type { ZodType } from 'zod';
import { ANALYZER_VERSION } from '../files/analysis-request';
import type { PolicySnapshot } from '../policy/policy.schema';

export type QuoteItem = typeof quoteItems.$inferSelect;
type AnalysisItem = Pick<QuoteItem, 'id' | 'itemNo' | 'materialCode'>;
export type ModelFile = typeof uploadedFiles.$inferSelect;
export type AnalysisRow = typeof meshAnalyses.$inferSelect;
export type AnalysisCandidate = {
  job: typeof analysisJobs.$inferSelect;
  analysis: AnalysisRow;
};
export type DfmResult = ReturnType<typeof evaluateMeshAnalysis>;

function validOrNull<T>(value: T, schema: ZodType): T | null {
  return schema.safeParse(value).success ? value : null;
}

/** 워커 DB 행의 잘못된 수치는 미측정으로 소비한다. 원본 행과 다른 규칙의 근거는 보존한다. */
function safeMeasurements(a: AnalysisRow): AnalysisRow {
  const fields = dfmMeasurementsSchema.shape;
  return {
    ...a,
    bboxXMm: validOrNull(a.bboxXMm, bboxSchema.shape.x.nullable()),
    bboxYMm: validOrNull(a.bboxYMm, bboxSchema.shape.y.nullable()),
    bboxZMm: validOrNull(a.bboxZMm, bboxSchema.shape.z.nullable()),
    volumeMm3: validOrNull(a.volumeMm3, fields.volumeMm3),
    surfaceAreaMm2: validOrNull(a.surfaceAreaMm2, fields.surfaceAreaMm2),
    overhangRatio: validOrNull(a.overhangRatio, fields.overhangRatio),
    wallThicknessP01Mm: validOrNull(
      a.wallThicknessP01Mm,
      fields.wallThicknessP01Mm,
    ),
    // 상태가 있으면 assessMinFeature가 잔여 수치·상태 모순을 직접 검사한다.
    minFeatureMm:
      a.measurementStatus == null
        ? validOrNull(a.minFeatureMm, fields.minFeatureMm)
        : a.minFeatureMm,
    orientations: validOrNull(a.orientations, orientationsSchema.nullable()),
    outputStorageKey: validOrNull(a.outputStorageKey, fields.outputStorageKey),
  };
}

/**
 * candidates는 작업 finished_at DESC 순서. 부분 성공은 건너뛰고 과거의 완전한 결과를 찾는다.
 * 옛 분석기 버전의 결과는 완전해도 쓰지 않는다 (측정 상태 v2 전환 뒤 v1로 대체 금지, 재분석. 108 BE 회신)
 */
export function selectQuoteAnalysis(
  policy: PolicySnapshot,
  item: AnalysisItem,
  file: ModelFile,
  candidates: readonly AnalysisCandidate[],
  options?: DfmEvaluationOptions,
) {
  const context = {
    itemNo: item.itemNo,
    materialCode: item.materialCode!,
    fileId: file.id,
    quoteItemId: item.id,
    quoteRevisionId: null,
  };
  let fallback: { analysis: AnalysisRow; dfm: DfmResult } | null = null;
  for (const candidate of candidates) {
    const { job, analysis } = candidate;
    if (
      job.fileId !== file.id ||
      job.status !== 'SUCCEEDED' ||
      !job.finishedAt ||
      job.meshAnalysisId !== analysis.id ||
      (job.analysisKey !== null && job.analysisKey !== analysis.analysisKey) ||
      analysis.unit !== file.unit ||
      job.analyzerVersion !== analysis.analyzerVersion ||
      analysis.analyzerVersion !== ANALYZER_VERSION ||
      !analysis.analysisKey ||
      !analysis.analyzerVersion ||
      !analysis.settingsHash
    )
      continue;
    const dfm = evaluateMeshAnalysis(
      policy,
      context,
      safeMeasurements(analysis),
      options,
    );
    fallback ??= { analysis, dfm };
    if (dfm.canCalculate) return { analysis, dfm, complete: true };
  }
  return {
    analysis: fallback?.analysis ?? null,
    dfm: fallback?.dfm ?? evaluateMeshAnalysis(policy, context, null, options),
    complete: false,
  };
}

/**
 * 견적 계산과 운영자 조정 화면이 같은 분석 결과와 진행 상태를 사용한다.
 * options는 DFM 검증 스위치(dfmEvaluationOptions)를 넘긴다
 */
export function resolveQuoteAnalysis(
  policy: PolicySnapshot,
  item: AnalysisItem,
  file: ModelFile,
  current: AnalysisCandidate['job'] | null | undefined,
  candidates: readonly AnalysisCandidate[],
  options?: DfmEvaluationOptions,
) {
  const material = policy.materials.find(
    (m) => m.active && m.code === item.materialCode,
  );
  // 재질 미확정이면 완료 여부만 확인하고 해당 재질의 DFM 판정은 공개하지 않는다.
  const supported =
    material?.code ?? policy.materials.find((m) => m.active)?.code;
  if (!supported)
    throw new ApiError(503, 'POLICY_UNAVAILABLE', '활성 재질이 없습니다');
  const selected = selectQuoteAnalysis(
    policy,
    { ...item, materialCode: supported },
    file,
    candidates,
    options,
  );
  const job = current ?? candidates.find((c) => c.job.fileId === file.id)?.job;
  const pending =
    !selected.complete &&
    (!job || job.status === 'QUEUED' || job.status === 'RUNNING');
  // 측정을 끝까지 못 한 복잡한 모델: 상한으로 빠진 측정이 있거나, 분석 작업이 시간 · 메모리 상한으로 끝났다.
  // 재질 미확정이라 DFM을 숨겨도 사유는 남긴다 (COMPLEX_MODEL, docs/ai/complex-model-review.md)
  const complexModel =
    !pending &&
    (selected.dfm.reviewReasons.includes('COMPLEX_MODEL') ||
      (!selected.complete && isComplexFailure(job)));
  return { selected, material, job, pending, complexModel };
}
