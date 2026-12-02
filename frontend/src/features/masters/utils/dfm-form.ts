import type { DfmSetting } from '../api/masters-api';
import {
  numberError,
  percentText,
  ratioFromPercent,
  type NumberRule,
} from './number-input';

/** 입력 칸 값은 문자열로 들고 있다가 저장할 때 숫자로 바꾼다 */
export type DfmForm = {
  /** 벽 두께가 이보다 얇으면 제작 불가(FAIL). mm */
  minWallFailMm: string;
  /** 가장 작은 형상이 이보다 작으면 경고(WARN). mm */
  minFeatureWarnMm: string;
  /** 오버행 면적 비율이 이보다 크면 경고(WARN). 서버 값은 비율(0.3)이고 화면은 퍼센트(30) */
  overhangPercent: string;
};

export type DfmField = keyof DfmForm;
export type DfmErrors = Partial<Record<DfmField, string>>;

export const DFM_FIELD_LABEL: Record<DfmField, string> = {
  minWallFailMm: '벽 두께 제작 불가 기준',
  minFeatureWarnMm: '미세 형상 경고 기준',
  overhangPercent: '오버행 경고 비율',
};

/**
 * 입력 범위. 서버(backend/src/policy/policy.schema.ts)는 두께 기준을 양수로, 오버행 비율을 0~1로만 요구한다.
 * 두께 10mm 이하·소수 2자리(0.01mm)는 엉뚱한 큰 값이 판정을 무의미하게 만들지 않게 화면에서 거는 한도다
 * (출력 가능한 최소 두께는 보통 1mm 안쪽이고 재질별 벽 두께 경고 기준도 0.6~1.0mm다).
 */
export const DFM_LIMITS = {
  thicknessMm: 10,
  thicknessDigits: 2,
  overhangPercent: 100,
  percentDigits: 4,
} as const;

const THICKNESS: NumberRule = {
  moreThan: 0,
  max: DFM_LIMITS.thicknessMm,
  digits: DFM_LIMITS.thicknessDigits,
};
const OVERHANG: NumberRule = {
  max: DFM_LIMITS.overhangPercent,
  digits: DFM_LIMITS.percentDigits,
};

export function dfmToForm(setting: DfmSetting): DfmForm {
  return {
    minWallFailMm: String(setting.min_wall_fail_mm),
    minFeatureWarnMm: String(setting.min_feature_warn_mm),
    overhangPercent: percentText(setting.overhang_warn_ratio),
  };
}

export type DfmResult =
  { ok: true; value: DfmSetting } | { ok: false; errors: DfmErrors };

/** 입력을 서버 형식으로 바꾼다. 고치지 않은 칸은 처음 값을 그대로 보낸다 */
export function validateDfmForm(form: DfmForm, initial: DfmSetting): DfmResult {
  const start = dfmToForm(initial);
  const errors: DfmErrors = {};
  const read = (
    field: DfmField,
    original: number,
    rule: NumberRule,
    convert: (value: number) => number = (value) => value,
  ): number => {
    const text = form[field].trim();
    if (text === start[field]) return original;
    const parsed = numberError(text, rule);
    if (typeof parsed === 'string') {
      errors[field] = parsed;
      return 0;
    }
    return convert(parsed);
  };

  const minWallFail = read(
    'minWallFailMm',
    initial.min_wall_fail_mm,
    THICKNESS,
  );
  const minFeatureWarn = read(
    'minFeatureWarnMm',
    initial.min_feature_warn_mm,
    THICKNESS,
  );
  const overhang = read(
    'overhangPercent',
    initial.overhang_warn_ratio,
    OVERHANG,
    ratioFromPercent,
  );

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      min_wall_fail_mm: minWallFail,
      min_feature_warn_mm: minFeatureWarn,
      overhang_warn_ratio: overhang,
    },
  };
}

export function changedDfmFormFields(
  form: DfmForm,
  initial: DfmForm,
): DfmField[] {
  return (Object.keys(DFM_FIELD_LABEL) as DfmField[]).filter(
    (field) => form[field].trim() !== initial[field].trim(),
  );
}

/** 서버 필드 이름 → 입력 칸 (서버 오류 경로 연결용) */
export const DFM_SERVER_FIELDS = {
  min_wall_fail_mm: 'minWallFailMm',
  min_feature_warn_mm: 'minFeatureWarnMm',
  overhang_warn_ratio: 'overhangPercent',
} as const satisfies Record<string, DfmField>;
