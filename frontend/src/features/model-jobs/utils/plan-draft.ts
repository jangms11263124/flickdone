import type { ModelInterpretation } from '../api/contract';
import type {
  ModelJob,
  ModelJobCreate,
  ModelJobOperation,
} from '../api/model-jobs-api';

/** 기본 크기(가장 긴 변): 해석에 크기가 없을 때 (213 C5, 2026-11-03 민석 결정) */
export const DEFAULT_MAX_DIMENSION_MM = 40;
export const SIZE_PRESETS_MM = [50, 70, 100] as const;

export type Range = { min: number; max: number };
/** 새로 만들 때 가장 긴 변 (docs/api.md 14장 output.maxDimensionMm) */
export const SIZE_RANGE: Range = { min: 5, max: 200 };
/** 예전 키링 고리(KEYRING_LOOP) 구멍 · 두께 (계약 5.4). 새 해석은 자리를 서버가 정하는 키링 구멍(KEYRING_HOLE)을 쓴다 */
export const HOLE_RANGE: Range = { min: 2, max: 10 };
export const BAND_RANGE: Range = { min: 1, max: 5 };
export const DEFAULT_HOLE_MM = 4;
export const DEFAULT_BAND_MM = 2;

type ResizeOp = Extract<ModelJobOperation, { op: 'RESIZE' }>;
type LoopOp = Extract<ModelJobOperation, { op: 'KEYRING_LOOP' }>;
type KeyringOp = Extract<
  ModelJobOperation,
  { op: 'KEYRING_LOOP' | 'KEYRING_HOLE' }
>;

/**
 * 키링 종류. LOOP: 예전 해석 · 작업의 출력하는 고리(구멍 · 두께를 고른다).
 * HOLE: 자리와 종류(아이핀 구멍 · 납작한 판을 뚫는 구멍)를 서버가 모양을 보고 정하는 키링 구멍 (S15P31D110-371)
 */
export type KeyringKind = 'LOOP' | 'HOLE';

const isLongestResize = (op: ModelJobOperation): op is ResizeOp =>
  op.op === 'RESIZE' && op.axis === 'LONGEST';
const isLoop = (op: ModelJobOperation): op is LoopOp =>
  op.op === 'KEYRING_LOOP';
/** 키링 연산(고리 · 구멍)인지 */
export const isKeyringOp = (op: ModelJobOperation): op is KeyringOp =>
  op.op === 'KEYRING_LOOP' || op.op === 'KEYRING_HOLE';

/** 연산 목록의 키링 종류. 키링이 없으면 null */
export function keyringKindOf(
  ops: readonly ModelJobOperation[] | null | undefined,
): KeyringKind | null {
  const op = (ops ?? []).find(isKeyringOp);
  if (!op) return null;
  return op.op === 'KEYRING_HOLE' ? 'HOLE' : 'LOOP';
}

/**
 * 확인 카드의 키링 줄. 고객이 '달기' · '뚫기'를 끄면 enabled가 false다.
 * 고리(LOOP)는 구멍 · 두께를 고치고, 구멍(HOLE)은 자리 · 크기를 서버가 정해 켜고 끄기만 한다
 */
export type KeyringDraft =
  | { kind: 'LOOP'; enabled: boolean; hole: string; band: string }
  | { kind: 'HOLE'; enabled: boolean };

/**
 * 확인 카드에서 고치는 값. 입력 중인 글자(빈칸 · 소수점)를 그대로 둔다.
 * keyring은 해석에 키링 고리 · 구멍이 있을 때만 있다
 */
export type GenDraft = {
  size: string;
  keyring: KeyringDraft | null;
};

function keyringDraft(op: KeyringOp | undefined): KeyringDraft | null {
  if (!op) return null;
  if (op.op === 'KEYRING_HOLE') return { kind: 'HOLE', enabled: true };
  return {
    kind: 'LOOP',
    enabled: true,
    hole: String(op.holeDiameterMm ?? DEFAULT_HOLE_MM),
    band: String(op.bandThicknessMm ?? DEFAULT_BAND_MM),
  };
}

export function isGenerate(interpretation: ModelInterpretation): boolean {
  return interpretation.plan?.generative?.mode === 'GENERATE';
}

export function initialDraft(interpretation: ModelInterpretation): GenDraft {
  const ops = interpretation.plan?.operations ?? [];
  const resize = ops.find(isLongestResize);
  return {
    size: String(resize?.targetMm ?? DEFAULT_MAX_DIMENSION_MM),
    keyring: keyringDraft(ops.find(isKeyringOp)),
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
  const sent = (job.plan.operations ?? []).find(isKeyringOp);
  let keyring = base.keyring;
  if (keyring) {
    // 해석과 같은 종류의 키링을 보냈으면 그 값으로, 보내지 않았으면 끈 상태로 연다
    const restored = keyringDraft(sent);
    keyring =
      restored?.kind === keyring.kind
        ? restored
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
  if (draft.keyring?.kind === 'LOOP' && draft.keyring.enabled) {
    errors.hole = rangeError(draft.keyring.hole, HOLE_RANGE);
    errors.band = rangeError(draft.keyring.band, BAND_RANGE);
  }
  return Object.fromEntries(
    Object.entries(errors).filter(([, message]) => message),
  );
}

/**
 * 확인한 값으로 작업 접수 본문을 만든다. 새로 만들면 해석의 '가장 긴 변' 크기 맞춤 대신 output.maxDimensionMm을 보내고
 * (같은 크기 맞춤을 두 번 하지 않게), 키링은 연산 순서를 지킨 채 고리는 고친 값으로 바꾸고, 구멍은 그대로 두거나 끄면 뺀다.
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
      if (!isKeyringOp(op)) return [op];
      if (!draft.keyring?.enabled) return [];
      if (!isLoop(op) || draft.keyring.kind !== 'LOOP') return [op];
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
 * 키링만 다는 편집에서 '달기' · '뚫기'를 끄면 접수하지 않는다
 */
export function isEmptyEdit(
  interpretation: ModelInterpretation,
  draft: GenDraft,
): boolean {
  const { plan } = createBody(interpretation, draft);
  return !plan.generative && (plan.operations ?? []).length === 0;
}

/**
 * 한 줄 요약에 들어가는 값. 키링 고리가 없으면 holeDiameterMm를 비운다.
 * keyringHole은 자리 · 크기를 서버가 정하는 키링 구멍이 있을 때만 true다
 */
export type SpecParts = {
  subjectKo?: string;
  maxDimensionMm?: number | string;
  holeDiameterMm?: number | string;
  keyringHole?: boolean;
};

/**
 * "아기 고양이 피규어 · 가장 긴 변 40mm · 키링 구멍" (와이어프레임 GenQueue · GenProgress 대화).
 * 예전 고리 작업은 "· 키링 고리(구멍 4mm)"
 */
export function specLine({
  subjectKo,
  maxDimensionMm,
  holeDiameterMm,
  keyringHole,
}: SpecParts): string {
  return [
    subjectKo,
    maxDimensionMm !== undefined && `가장 긴 변 ${maxDimensionMm}mm`,
    holeDiameterMm !== undefined && `키링 고리(구멍 ${holeDiameterMm}mm)`,
    keyringHole && '키링 구멍',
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
  const { keyring } = draft;
  return {
    subjectKo: interpretation.subjectKo,
    maxDimensionMm:
      isGenerate(interpretation) && !errors.size ? draft.size : undefined,
    holeDiameterMm:
      keyring?.kind === 'LOOP' && keyring.enabled && !errors.hole
        ? keyring.hole
        : undefined,
    keyringHole: keyring?.kind === 'HOLE' && keyring.enabled ? true : undefined,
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
  const ops = job.plan.operations ?? [];
  const loop = ops.find(isLoop);
  return specLine({
    subjectKo,
    maxDimensionMm: job.output.maxDimensionMm,
    holeDiameterMm: loop ? (loop.holeDiameterMm ?? DEFAULT_HOLE_MM) : undefined,
    keyringHole: ops.some((op) => op.op === 'KEYRING_HOLE') || undefined,
  });
}
