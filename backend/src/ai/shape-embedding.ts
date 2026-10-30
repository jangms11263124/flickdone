/**
 * F2-05 RAG 형상 특징 벡터 (S15P31D110-114).
 *
 * 출력 이력(형상표)과 신규 메시(AI 측정)가 같은 함수·버전으로 벡터를 만든다.
 * 입력 키는 print_history.features·mesh_analyses.features와 같은 6개다 (MR !111).
 * BE 검색은 코사인 유사도를 쓰므로, 공식 형상 96종에서 구한 고정 평균·표준편차로
 * 표준화해 유사도가 실제로 벌어지게 한다. 상수를 바꾸면 버전도 올린다.
 * 근거: docs/ai/114-shape-feature-embedding.md
 * 상수 재계산: AI/mesh_measurement/tools/shape_embedding_reference.py
 */

import { Logger } from '@nestjs/common';

export const SHAPE_EMBEDDING_VERSION = 'shape-feature-v1';

export const SHAPE_FEATURE_KEYS = [
  'bboxXMm',
  'bboxYMm',
  'bboxZMm',
  'volumeMm3',
  'surfaceAreaMm2',
  'overhangRatio',
] as const;
type FeatureKey = (typeof SHAPE_FEATURE_KEYS)[number];

/** 벡터 차원 순서. 이름·순서를 바꾸면 버전을 올린다 */
export const SHAPE_VECTOR_COMPONENTS = [
  'logBboxZ', // 출력 방향 높이: 실측 시간이 길어지는 원인 (더미 README)
  'logBboxXYMax', // 바닥면에서 돌려도 같은 형상이라 X·Y는 정렬한다
  'logBboxXYMin',
  'logVolume',
  'logSurfaceArea',
  'overhangRatio', // 서포트: 시간·재료 보정과 가장 강하게 관련
  'bboxFill', // 부피 ÷ bbox 부피
  'compactness', // 36πV²/A³ (구 = 1)
] as const;

/** 공식 형상표 96종(부피 있는 형상)의 모집단 평균·표준편차 */
const MEAN = [
  2.80876, 3.65177, 3.42767, 9.00355, 8.51634, 0.0350625, 0.524432, 0.177641,
];
const STD = [
  0.89578, 0.711153, 0.580553, 1.45008, 1.12546, 0.0886657, 0.323343, 0.246416,
];

export type ShapeVectorResult =
  | { ok: true; vector: number[] }
  | {
      ok: false;
      reason: 'MISSING_FEATURE' | 'NON_FINITE_FEATURE' | 'OUT_OF_RANGE_FEATURE';
      key: FeatureKey;
    };

/** 누락·NaN·범위 밖을 구분해 돌려준다. 실패를 0이나 기본값으로 메우지 않는다 */
export function shapeVector(
  features: Readonly<Record<string, unknown>>,
): ShapeVectorResult {
  const values = {} as Record<FeatureKey, number>;
  for (const key of SHAPE_FEATURE_KEYS) {
    const value = features[key];
    if (value === undefined || value === null)
      return { ok: false, reason: 'MISSING_FEATURE', key };
    if (typeof value !== 'number' || !Number.isFinite(value))
      return { ok: false, reason: 'NON_FINITE_FEATURE', key };
    const outOfRange =
      key === 'overhangRatio' ? value < 0 || value > 1 : value <= 0;
    if (outOfRange) return { ok: false, reason: 'OUT_OF_RANGE_FEATURE', key };
    values[key] = value;
  }
  const { bboxXMm: x, bboxYMm: y, bboxZMm: z } = values;
  const { volumeMm3: v, surfaceAreaMm2: a, overhangRatio: o } = values;
  const raw = [
    Math.log(z),
    Math.log(Math.max(x, y)),
    Math.log(Math.min(x, y)),
    Math.log(v),
    Math.log(a),
    o,
    v / (x * y * z),
    (36 * Math.PI * v * v) / (a * a * a),
  ];
  return { ok: true, vector: raw.map((r, i) => (r - MEAN[i]!) / STD[i]!) };
}

/**
 * quote-rag.service의 ShapeEmbeddingProvider 계약(api.md 12.2)을 만족한다.
 * 순환 참조를 피하려고 상속하지 않고 같은 모양으로 둔다. 모델 호출이 없는 결정적 계산이다.
 * 실패는 null로 돌려주므로 사유·키는 경고 로그로 남긴다 (값은 남기지 않는다).
 */
export class ShapeFeatureEmbeddingProvider {
  readonly embeddingVersion: string = SHAPE_EMBEDDING_VERSION;
  private readonly logger = new Logger(ShapeFeatureEmbeddingProvider.name);

  embedShape(
    features: Record<string, number>,
    signal: AbortSignal,
  ): Promise<{ vector: number[]; embeddingVersion: string } | null> {
    if (signal.aborted) return Promise.resolve(null);
    const result = shapeVector(features);
    if (!result.ok) {
      this.logger.warn(
        `형상 벡터를 만들지 못함: ${result.reason} (${result.key})`,
      );
      return Promise.resolve(null);
    }
    return Promise.resolve({
      vector: result.vector,
      embeddingVersion: this.embeddingVersion,
    });
  }
}
