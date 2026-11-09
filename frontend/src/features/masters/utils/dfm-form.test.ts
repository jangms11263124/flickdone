import { describe, expect, it } from 'vitest';
import type { DfmSetting } from '../api/masters-api';
import {
  changedDfmFormFields,
  dfmToForm,
  validateDfmForm,
  type DfmForm,
} from './dfm-form';

const initial: DfmSetting = {
  min_wall_fail_mm: 0.4,
  min_feature_warn_mm: 0.3,
  overhang_warn_ratio: 0.3,
};
const base = dfmToForm(initial);
const errorsOf = (patch: Partial<DfmForm>) => {
  const result = validateDfmForm({ ...base, ...patch }, initial);
  return result.ok ? null : result.errors;
};

describe('DFM 기준값 폼', () => {
  it('서버 값을 화면 단위로 보인다 (오버행은 퍼센트)', () => {
    expect(base).toEqual({
      minWallFailMm: '0.4',
      minFeatureWarnMm: '0.3',
      overhangPercent: '30',
    });
  });

  it('고치지 않으면 처음 값을 그대로 보낸다', () => {
    expect(validateDfmForm(base, initial)).toEqual({
      ok: true,
      value: initial,
    });
  });

  it('고친 칸만 서버 단위로 바꾼다 (퍼센트 → 비율)', () => {
    expect(
      validateDfmForm(
        {
          minWallFailMm: '0.5',
          minFeatureWarnMm: '0.25',
          overhangPercent: '27.5',
        },
        initial,
      ),
    ).toEqual({
      ok: true,
      value: {
        min_wall_fail_mm: 0.5,
        min_feature_warn_mm: 0.25,
        overhang_warn_ratio: 0.275,
      },
    });
  });

  it('두께 기준: 0 초과 10mm 이하, 소수 2자리까지', () => {
    for (const field of ['minWallFailMm', 'minFeatureWarnMm'] as const) {
      expect(errorsOf({ [field]: '0' })).toEqual({
        [field]: '0보다 큰 값을 입력해주세요.',
      });
      expect(errorsOf({ [field]: '0.123' })).toEqual({
        [field]: '소수 2자리까지 입력할 수 있어요.',
      });
      expect(errorsOf({ [field]: '11' })).toEqual({
        [field]: '10 이하로 입력해주세요.',
      });
      expect(errorsOf({ [field]: '0.01' })).toBeNull();
      expect(errorsOf({ [field]: '10' })).toBeNull();
      expect(errorsOf({ [field]: '' })).toEqual({
        [field]: '0 이상의 숫자로 입력해주세요.',
      });
    }
  });

  it('오버행 비율: 0~100%, 소수 4자리까지 (0은 허용)', () => {
    expect(errorsOf({ overhangPercent: '100.5' })).toEqual({
      overhangPercent: '100 이하로 입력해주세요.',
    });
    expect(errorsOf({ overhangPercent: '0.12345' })).toEqual({
      overhangPercent: '소수 4자리까지 입력할 수 있어요.',
    });
    expect(errorsOf({ overhangPercent: '0' })).toBeNull();
    expect(errorsOf({ overhangPercent: '100' })).toBeNull();
  });

  it('바뀐 칸을 알려 준다', () => {
    expect(changedDfmFormFields(base, base)).toEqual([]);
    expect(
      changedDfmFormFields({ ...base, overhangPercent: '31' }, base),
    ).toEqual(['overhangPercent']);
  });
});
