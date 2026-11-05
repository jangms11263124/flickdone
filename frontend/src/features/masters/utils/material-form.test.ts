import { describe, expect, it } from 'vitest';
import { samplePolicy } from '../test/sample-policy';
import {
  changedMaterialFields,
  changedMaterialFormFields,
  emptyMaterialForm,
  materialPatch,
  materialToForm,
  validateMaterialForm,
  type MaterialForm,
} from './material-form';

const { finishes, materials } = samplePolicy;
const [grey] = materials;
const context = {
  mode: 'create' as const,
  takenCodes: materials.map((m) => m.code),
  finishes,
};

const valid: MaterialForm = {
  code: 'tough_black',
  name: ' 터프 블랙 ',
  pricePerCm3Krw: '420',
  densityGCm3: '1.2',
  supportFactor: '0.25',
  minWallMm: '0.8',
  layers: [
    { height: '0.1', seconds: '10' },
    { height: '0.05', seconds: '15.5' },
  ],
  finishesAllowed: ['POLISH', 'BASIC'],
  active: true,
};

function errorsOf(form: MaterialForm, ctx = context) {
  const result = validateMaterialForm(form, ctx);
  if (result.ok) throw new Error('오류가 있어야 한다');
  return result.errors;
}

describe('재질 입력 검증', () => {
  it('올바른 입력은 서버 형식으로 바꾼다 (코드 대문자, 레이어 키 소수 둘째 자리, 후공정 목록 순서)', () => {
    const result = validateMaterialForm(valid, context);
    expect(result).toEqual({
      ok: true,
      value: {
        code: 'TOUGH_BLACK',
        name: '터프 블랙',
        pricePerCm3Krw: 420,
        densityGCm3: 1.2,
        supportFactor: 0.25,
        minWallMm: 0.8,
        secPerLayer: { '0.10': 10, '0.05': 15.5 },
        finishesAllowed: ['BASIC', 'POLISH'],
        active: true,
      },
    });
  });

  it('처음 폼에는 필수 후공정이 이미 골라져 있다', () => {
    expect(emptyMaterialForm(finishes).finishesAllowed).toEqual(['BASIC']);
  });

  it('코드는 형식과 중복을 검사하고 편집할 때는 검사하지 않는다', () => {
    expect(errorsOf({ ...valid, code: '' }).code).toContain('입력');
    expect(errorsOf({ ...valid, code: 'a-b' }).code).toContain('대문자');
    expect(errorsOf({ ...valid, code: 'std_grey' }).code).toBe(
      '이미 있는 코드예요.',
    );
    const edit = validateMaterialForm(materialToForm(grey), {
      ...context,
      mode: 'edit',
    });
    expect(edit.ok).toBe(true);
  });

  it('숫자 칸의 형식과 범위를 서버 규칙대로 검사한다', () => {
    const errors = errorsOf({
      ...valid,
      name: '  ',
      pricePerCm3Krw: '1.5',
      densityGCm3: '0',
      supportFactor: '100',
      minWallMm: '-1',
    });
    expect(errors.name).toBeTruthy();
    expect(errors.pricePerCm3Krw).toContain('정수');
    expect(errors.densityGCm3).toContain('0보다 큰');
    expect(errors.supportFactor).toContain('99.999 이하');
    expect(errors.minWallMm).toContain('숫자');
    expect(errorsOf({ ...valid, densityGCm3: '1.2345' }).densityGCm3).toContain(
      '소수 3자리',
    );
    expect(errorsOf({ ...valid, minWallMm: '0.123' }).minWallMm).toContain(
      '소수 2자리',
    );
    expect(errorsOf({ ...valid, pricePerCm3Krw: '1e3' }).pricePerCm3Krw).toBe(
      '0 이상의 숫자로 입력해주세요.',
    );
  });

  it('단가는 DB 정수 컬럼 한계(2,147,483,647)까지만 받는다 (서버는 그 위 값에서 400이 아니라 500이 난다)', () => {
    const ok = validateMaterialForm(
      { ...valid, pricePerCm3Krw: '2147483647' },
      context,
    );
    expect(ok.ok).toBe(true);
    for (const text of [
      '2147483648',
      '9007199254740991',
      '99999999999999999999',
    ]) {
      expect(errorsOf({ ...valid, pricePerCm3Krw: text }).pricePerCm3Krw).toBe(
        '2,147,483,647 이하로 입력해주세요.',
      );
    }
  });

  it('레이어 줄은 1개 이상, 두께 중복 없이, 두께·시간 모두 양수여야 한다', () => {
    expect(errorsOf({ ...valid, layers: [] }).layers).toContain('1개 이상');
    expect(
      errorsOf({
        ...valid,
        layers: [
          { height: '0.1', seconds: '10' },
          { height: '0.10', seconds: '12' },
        ],
      }).layers,
    ).toContain('두 번');
    expect(
      errorsOf({ ...valid, layers: [{ height: '0.1', seconds: '0' }] }).layers,
    ).toContain('1번째 줄 출력 시간');
    expect(
      errorsOf({ ...valid, layers: [{ height: '10', seconds: '5' }] }).layers,
    ).toContain('9.99 이하');
    expect(
      errorsOf({ ...valid, layers: [{ height: '0.123', seconds: '5' }] })
        .layers,
    ).toContain('소수 2자리');
  });

  it('사용 중인 재질은 필수 후공정을 허용해야 하고 비활성 재질은 면제된다', () => {
    const missing = errorsOf({ ...valid, finishesAllowed: ['POLISH'] });
    expect(missing.finishesAllowed).toContain('기본 후처리');
    const inactive = validateMaterialForm(
      { ...valid, finishesAllowed: ['POLISH'], active: false },
      context,
    );
    expect(inactive.ok).toBe(true);
  });
});

describe('재질 변경 내용', () => {
  const edited = (patch: Partial<typeof grey>) => ({ ...grey, ...patch });

  it('바뀐 항목만 PATCH 본문에 담는다 (code는 항상)', () => {
    const next = edited({
      pricePerCm3Krw: 400,
      secPerLayer: { '0.10': 9, '0.05': 14, '0.20': 6 },
      finishesAllowed: ['BASIC'],
    });
    expect(changedMaterialFields(grey, next)).toEqual([
      'pricePerCm3Krw',
      'layers',
      'finishesAllowed',
    ]);
    expect(materialPatch(grey, next)).toEqual({
      code: 'STD_GREY',
      pricePerCm3Krw: 400,
      secPerLayer: { '0.10': 9, '0.05': 14, '0.20': 6 },
      finishesAllowed: ['BASIC'],
    });
  });

  it('레이어 키 표기(0.1 / 0.10)나 후공정 순서만 다르면 바뀐 것으로 보지 않는다', () => {
    const same = edited({
      secPerLayer: { '0.1': 9, '0.05': 14 },
      finishesAllowed: ['POLISH', 'BASIC'],
    });
    expect(changedMaterialFields(grey, same)).toEqual([]);
    expect(materialPatch(grey, same)).toEqual({ code: 'STD_GREY' });
  });

  it('입력 중인 폼의 바뀐 항목을 처음 값과 비교해 알려 준다', () => {
    const initial = materialToForm(grey);
    expect(changedMaterialFormFields(initial, initial)).toEqual([]);
    expect(
      changedMaterialFormFields(
        {
          ...initial,
          name: '새 이름',
          layers: [{ height: '0.10', seconds: '9' }],
          finishesAllowed: ['BASIC'],
        },
        initial,
      ),
    ).toEqual(['name', 'layers', 'finishesAllowed']);
    // 앞뒤 공백만 다른 것은 바뀐 것이 아니다
    expect(
      changedMaterialFormFields(
        { ...initial, name: ` ${grey.name} ` },
        initial,
      ),
    ).toEqual([]);
  });

  it('레이어 두께는 작은 순서로 폼에 보인다', () => {
    expect(materialToForm(grey).layers.map((row) => row.height)).toEqual([
      '0.05',
      '0.10',
    ]);
  });
});
