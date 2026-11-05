import { describe, expect, it } from 'vitest';
import { samplePolicy } from '../test/sample-policy';
import {
  changedFinishFields,
  changedFinishFormFields,
  emptyFinishForm,
  finishPatch,
  finishToForm,
  validateFinishForm,
  type FinishForm,
} from './finish-form';

const { finishes, materials } = samplePolicy;
const [basic, polish] = finishes;
type Context = Parameters<typeof validateFinishForm>[1];
const create: Context = {
  mode: 'create',
  takenCodes: finishes.map((f) => f.code),
  materials,
};
const edit: Context = { ...create, mode: 'edit' };

const valid: FinishForm = {
  code: 'coat',
  name: ' 투명 코팅 ',
  required: false,
  pricingType: 'PER_SURFACE',
  baseKrw: '0',
  krwPerCm2: '20',
  overhangMultiplier: '1.5',
  leadTimeAddDays: '1',
  active: true,
};

function errorsOf(form: FinishForm, ctx: Context = create) {
  const result = validateFinishForm(form, ctx);
  if (result.ok) throw new Error('오류가 있어야 한다');
  return result.errors;
}

describe('후공정 입력 검증', () => {
  it('올바른 입력은 서버 형식으로 바꾼다', () => {
    expect(validateFinishForm(valid, create)).toEqual({
      ok: true,
      value: {
        code: 'COAT',
        name: '투명 코팅',
        required: false,
        pricingType: 'PER_SURFACE',
        baseKrw: 0,
        krwPerCm2: 20,
        overhangMultiplier: 1.5,
        leadTimeAddDays: 1,
        active: true,
      },
    });
  });

  it('새 후공정의 처음 값은 필수 아님·표면적 비례·비용 0이다', () => {
    expect(emptyFinishForm()).toMatchObject({
      required: false,
      pricingType: 'PER_SURFACE',
      baseKrw: '0',
      overhangMultiplier: '1',
      active: true,
    });
  });

  it('비용·납기·배수의 형식과 범위를 서버 규칙대로 검사한다', () => {
    const errors = errorsOf({
      ...valid,
      name: '',
      baseKrw: '10.5',
      krwPerCm2: 'abc',
      overhangMultiplier: '100',
      leadTimeAddDays: '366',
    });
    expect(errors.name).toBeTruthy();
    expect(errors.baseKrw).toContain('정수');
    expect(errors.krwPerCm2).toContain('숫자');
    expect(errors.overhangMultiplier).toContain('99.99 이하');
    expect(errors.leadTimeAddDays).toContain('365 이하');
    expect(
      errorsOf({ ...valid, overhangMultiplier: '1.234' }).overhangMultiplier,
    ).toContain('소수 2자리');
  });

  it('코드는 추가할 때 형식과 중복을 검사한다', () => {
    expect(errorsOf({ ...valid, code: 'basic' }).code).toBe(
      '이미 있는 코드예요.',
    );
    expect(errorsOf({ ...valid, code: '' }).code).toBeTruthy();
  });

  it('품목당·cm²당 비용은 DB 정수 컬럼 한계(2,147,483,647)까지만 받는다', () => {
    expect(
      validateFinishForm(
        { ...valid, baseKrw: '2147483647', krwPerCm2: '2147483647' },
        create,
      ).ok,
    ).toBe(true);
    for (const text of ['2147483648', '99999999999999999999']) {
      const errors = errorsOf({ ...valid, baseKrw: text, krwPerCm2: text });
      expect(errors.baseKrw).toBe('2,147,483,647 이하로 입력해주세요.');
      expect(errors.krwPerCm2).toBe('2,147,483,647 이하로 입력해주세요.');
    }
  });

  it('필수 후공정은 비활성화할 수 없다', () => {
    const errors = errorsOf({ ...finishToForm(basic), active: false }, edit);
    expect(errors.active).toBe('필수 후공정은 비활성화할 수 없어요.');
  });

  it('활성 재질이 있는데 새 후공정을 필수로 바로 추가할 수는 없다', () => {
    expect(errorsOf({ ...valid, required: true }).required).toContain(
      '필수 없이 추가',
    );
    // 활성 재질이 없으면 막을 이유가 없다
    const noActive = {
      ...create,
      materials: materials.map((m) => ({ ...m, active: false })),
    };
    expect(validateFinishForm({ ...valid, required: true }, noActive).ok).toBe(
      true,
    );
  });

  it('필수로 바꾸려면 활성 재질이 모두 그 후공정을 허용해야 한다', () => {
    // 연마(POLISH)는 STD_GREY만 허용하고 FLEX는 비활성이라, 활성 재질 기준으로는 통과한다
    expect(
      validateFinishForm({ ...finishToForm(polish), required: true }, edit).ok,
    ).toBe(true);
    const flexActive = {
      ...edit,
      materials: materials.map((m) => ({ ...m, active: true })),
    };
    expect(
      errorsOf({ ...finishToForm(polish), required: true }, flexActive)
        .required,
    ).toContain('플렉시블');
  });
});

describe('후공정 변경 내용', () => {
  it('바뀐 항목만 PATCH 본문에 담는다 (code는 항상)', () => {
    const next = { ...polish, krwPerCm2: 18, leadTimeAddDays: 2 };
    expect(changedFinishFields(polish, next)).toEqual([
      'krwPerCm2',
      'leadTimeAddDays',
    ]);
    expect(finishPatch(polish, next)).toEqual({
      code: 'POLISH',
      krwPerCm2: 18,
      leadTimeAddDays: 2,
    });
    expect(finishPatch(polish, polish)).toEqual({ code: 'POLISH' });
  });

  it('입력 중인 폼의 바뀐 항목을 처음 값과 비교해 알려 준다', () => {
    const initial = finishToForm(polish);
    expect(changedFinishFormFields(initial, initial)).toEqual([]);
    expect(
      changedFinishFormFields(
        { ...initial, name: '정밀 연마', pricingType: 'PER_ITEM' },
        initial,
      ),
    ).toEqual(['name', 'pricingType']);
  });
});
