import type { ModelInterpretation } from '../api/contract';
import type {
  ModelJob,
  ModelJobCreate,
  ModelJobOperation,
} from '../api/model-jobs-api';

/** 기본 크기(가장 긴 변): 해석에 크기가 없을 때 (213 C5, 2026-11-03 민석 결정) */
export const DEFAULT_MAX_DIMENSION_MM = 40;
export const SIZE_PRESETS_MM = [50, 100, 200] as const;

export type Range = { min: number; max: number };
/** 새로 만들 때 가장 긴 변 (docs/api.md 14장 output.maxDimensionMm) */
export const SIZE_RANGE: Range = { min: 5, max: 200 };
/** 키링 고리 구멍 · 두께 (계약 5.4) */
export const HOLE_RANGE: Range = { min: 2, max: 10 };
export const BAND_RANGE: Range = { min: 1, max: 5 };
export const DEFAULT_HOLE_MM = 4;
export const DEFAULT_BAND_MM = 2;

type ResizeOp = Extract<ModelJobOperation, { op: 'RESIZE' }>;
type KeyringOp = Extract<ModelJobOperation, { op: 'KEYRING_LOOP' }>;

const isLongestResize = (op: ModelJobOperation): op is ResizeOp =>
  op.op === 'RESIZE' && op.axis === 'LONGEST';
const isKeyring = (op: ModelJobOperation): op is KeyringOp =>
  op.op === 'KEYRING_LOOP';

/**
 * 확인 카드에서 고치는 값. 입력 중인 글자(빈칸 · 소수점)를 그대로 둔다.
 * keyring은 해석에 키링 고리가 있을 때만 있고, 고객이 '달기'를 끄면 enabled가 false다
 */
export type GenDraft = {
  size: string;
  keyring: { enabled: boolean; hole: string; band: string } | null;
};

export function isGenerate(interpretation: ModelInterpretation): boolean {
  return interpretation.plan?.generative?.mode === 'GENERATE';
}

export function initialDraft(interpretation: ModelInterpretation): GenDraft {
  const ops = interpretation.plan?.operations ?? [];
  const resize = ops.find(isLongestResize);
  const loop = ops.find(isKeyring);
  return {
    size: String(resize?.targetMm ?? DEFAULT_MAX_DIMENSION_MM),
    keyring: loop
      ? {
          enabled: true,
          hole: String(loop.holeDiameterMm ?? DEFAULT_HOLE_MM),
          band: String(loop.bandThicknessMm ?? DEFAULT_BAND_MM),
        }
      : null,
  };
}

/**
 * 접수했던 작업의 값으로 확인 카드를 다시 채운다. 그만두거나 치수 때문에 실패한 뒤 확인 카드로 돌아갈 때
 * 고객이 고른 크기 · 고리 값을 잃지 않게 한다. 고리 줄은 해석에 고리가 있을 때만 있고, 작업에 고리가 없으면 끈 상태다
 */
export function draftFromJob(
  job: Pick<ModelJob, 'plan' | 'output'>,
  interpretation: ModelInterpretation,
): GenDraft {
  const base = initialDraft(interpretation);
  const loop = (job.plan.operations ?? []).find(isKeyring);
  let keyring = base.keyring;
  if (keyring) {
    keyring = loop
      ? {
          enabled: true,
          hole: String(loop.holeDiameterMm ?? DEFAULT_HOLE_MM),
          band: String(loop.bandThicknessMm ?? DEFAULT_BAND_MM),
        }
      : { ...keyring, enabled: false };
  }
  return {
    size:
      job.output.maxDimensionMm === undefined
        ? base.size
        : String(job.output.maxDimensionMm),
    keyring,
  };
}

export function isDraftEdited(
  draft: GenDraft,
  interpretation: ModelInterpretation,
): boolean {
  return JSON.stringify(draft) !== JSON.stringify(initialDraft(interpretation));
}

export type DraftErrors = { size?: string; hole?: string; band?: string };

export function rangeError(
  text: string,
  { min, max }: Range,
): string | undefined {
  const value = Number(text.trim());
  // 빈칸 · 숫자가 아닌 값(NaN)은 비교가 모두 거짓이라 범위 밖과 같이 걸린다
  const valid = text.trim() !== '' && value >= min && value <= max;
  return valid ? undefined : `${min}~${max}mm로 적어주세요`;
}

/** 범위를 벗어난 칸의 오류 문구. 보이지 않는 칸(새로 만들기가 아닐 때 크기, 끈 고리)은 보지 않는다 */
export function draftErrors(
  draft: GenDraft,
  interpretation: ModelInterpretation,
): DraftErrors {
  const errors: DraftErrors = {};
  if (isGenerate(interpretation)) {
    errors.size = rangeError(draft.size, SIZE_RANGE);
  }
  if (draft.keyring?.enabled) {
    errors.hole = rangeError(draft.keyring.hole, HOLE_RANGE);
    errors.band = rangeError(draft.keyring.band, BAND_RANGE);
  }
  return Object.fromEntries(
    Object.entries(errors).filter(([, message]) => message),
  );
}

/**
 * 확인한 값으로 작업 접수 본문을 만든다. 새로 만들면 해석의 '가장 긴 변' 크기 맞춤 대신 output.maxDimensionMm을 보내고
 * (같은 크기 맞춤을 두 번 하지 않게), 키링 고리는 연산 순서를 지킨 채 고친 값으로 바꾸거나 뺀다.
 * draftErrors가 비어 있을 때만 부른다
 */
export function createBody(
  interpretation: ModelInterpretation,
  draft: GenDraft,
  sourceFileId?: string,
): ModelJobCreate {
  const plan = interpretation.plan ?? { generative: null, operations: [] };
  const generate = isGenerate(interpretation);
  const operations = (plan.operations ?? []).flatMap(
    (op): ModelJobOperation[] => {
      if (generate && isLongestResize(op)) return [];
      if (!isKeyring(op)) return [op];
      if (!draft.keyring?.enabled) return [];
      return [
        {
          ...op,
          holeDiameterMm: Number(draft.keyring.hole),
          bandThicknessMm: Number(draft.keyring.band),
        },
      ];
    },
  );
  return {
    plan: { generative: plan.generative, operations },
    ...(generate
      ? { output: { maxDimensionMm: Number(draft.size) } }
      : { sourceFileId }),
    interpretationId: interpretation.interpretationId,
  };
}

/**
 * 보낼 것이 없는 편집인지. 생성형 단계가 없으면(정밀 편집) 연산이 1개 이상 있어야 해서(BE planSchema)
 * 고리만 다는 편집에서 '달기'를 끄면 접수하지 않는다
 */
export function isEmptyEdit(
  interpretation: ModelInterpretation,
  draft: GenDraft,
): boolean {
  const { plan } = createBody(interpretation, draft);
  return !plan.generative && (plan.operations ?? []).length === 0;
}

/** 한 줄 요약에 들어가는 값. 키링 고리가 없으면 holeDiameterMm를 비운다 */
export type SpecParts = {
  subjectKo?: string;
  maxDimensionMm?: number | string;
  holeDiameterMm?: number | string;
};

/** "아기 고양이 피규어 · 가장 긴 변 40mm · 키링 고리(구멍 4mm)" (와이어프레임 GenQueue · GenProgress 대화) */
export function specLine({
  subjectKo,
  maxDimensionMm,
  holeDiameterMm,
}: SpecParts): string {
  return [
    subjectKo,
    maxDimensionMm !== undefined && `가장 긴 변 ${maxDimensionMm}mm`,
    holeDiameterMm !== undefined && `키링 고리(구멍 ${holeDiameterMm}mm)`,
  ]
    .filter((part): part is string => !!part)
    .join(' · ');
}

/** 확인 카드에서 고친 값. 범위를 벗어난 칸(errors)은 만들 값처럼 보이지 않게 뺀다 */
export function draftSpec(
  draft: GenDraft,
  interpretation: ModelInterpretation,
  errors: DraftErrors = {},
): SpecParts {
  return {
    subjectKo: interpretation.subjectKo,
    maxDimensionMm:
      isGenerate(interpretation) && !errors.size ? draft.size : undefined,
    holeDiameterMm:
      draft.keyring?.enabled && !errors.hole ? draft.keyring.hole : undefined,
  };
}

export function draftSpecLine(
  draft: GenDraft,
  interpretation: ModelInterpretation,
  errors: DraftErrors = {},
): string {
  return specLine(draftSpec(draft, interpretation, errors));
}

/** 접수한 작업의 같은 한 줄. 대상 이름은 해석에만 있어 따로 받는다 */
export function jobSpecLine(
  job: Pick<ModelJob, 'plan' | 'output'>,
  subjectKo?: string,
): string {
  const loop = (job.plan.operations ?? []).find(isKeyring);
  return specLine({
    subjectKo,
    maxDimensionMm: job.output.maxDimensionMm,
    holeDiameterMm: loop ? (loop.holeDiameterMm ?? DEFAULT_HOLE_MM) : undefined,
  });
}
