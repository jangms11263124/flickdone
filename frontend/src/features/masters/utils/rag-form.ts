import type { RagSetting } from '../api/masters-api';
import { numberError, type NumberRule } from './number-input';

/** 입력 칸 값은 문자열로 들고 있다가 저장할 때 숫자로 바꾼다 */
export type RagForm = {
  topK: string;
  clampMin: string;
  clampMax: string;
  defaultWhenNoMatch: string;
};

export type RagField = keyof RagForm;
export type RagErrors = Partial<Record<RagField, string>>;

export const RAG_FIELD_LABEL: Record<RagField, string> = {
  topK: '참고할 이력 수',
  clampMin: '보정 계수 하한',
  clampMax: '보정 계수 상한',
  defaultWhenNoMatch: '비슷한 이력이 없을 때 계수',
};

/**
 * 서버(backend/src/policy/policy.schema.ts)는 모두 양수만 요구하고 상한이 없다.
 * 100은 화면에서 거는 한도다(보정 계수는 보통 0.5~2, 참고 이력은 수십 건 안쪽).
 */
export const RAG_MAX = 100;
const TOP_K: NumberRule = { integer: true, moreThan: 0, max: RAG_MAX };
const FACTOR: NumberRule = { moreThan: 0, max: RAG_MAX, digits: 4 };

export function ragToForm(setting: RagSetting): RagForm {
  return {
    topK: String(setting.top_k),
    clampMin: String(setting.clamp_min),
    clampMax: String(setting.clamp_max),
    defaultWhenNoMatch: String(setting.default_when_no_match),
  };
}

export type RagResult =
  { ok: true; value: RagSetting } | { ok: false; errors: RagErrors };

/** 입력을 서버 형식으로 바꾼다. 고치지 않은 칸은 처음 값을 그대로 보낸다 */
export function validateRagForm(form: RagForm, initial: RagSetting): RagResult {
  const start = ragToForm(initial);
  const errors: RagErrors = {};
  const read = (field: RagField, original: number, rule: NumberRule) => {
    const text = form[field].trim();
    if (text === start[field]) return original;
    const parsed = numberError(text, rule);
    if (typeof parsed === 'string') {
      errors[field] = parsed;
      return 0;
    }
    return parsed;
  };

  const topK = read('topK', initial.top_k, TOP_K);
  const clampMin = read('clampMin', initial.clamp_min, FACTOR);
  const clampMax = read('clampMax', initial.clamp_max, FACTOR);
  const fallback = read(
    'defaultWhenNoMatch',
    initial.default_when_no_match,
    FACTOR,
  );
  if (!errors.clampMin && !errors.clampMax && clampMin > clampMax) {
    errors.clampMax = '보정 계수 하한 이상이어야 해요.';
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      top_k: topK,
      clamp_min: clampMin,
      clamp_max: clampMax,
      default_when_no_match: fallback,
    },
  };
}

export function changedRagFormFields(
  form: RagForm,
  initial: RagForm,
): RagField[] {
  return (Object.keys(RAG_FIELD_LABEL) as RagField[]).filter(
    (field) => form[field].trim() !== initial[field].trim(),
  );
}

/** 서버 필드 이름 → 입력 칸 (서버 오류 경로 연결용) */
export const RAG_SERVER_FIELDS = {
  top_k: 'topK',
  clamp_min: 'clampMin',
  clamp_max: 'clampMax',
  default_when_no_match: 'defaultWhenNoMatch',
} as const satisfies Record<string, RagField>;
