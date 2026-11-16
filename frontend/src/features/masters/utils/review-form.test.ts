import { describe, expect, it } from 'vitest';
import type { ReviewSetting } from '../api/masters-api';
import { samplePolicy } from '../test/sample-policy';
import {
  changedReviewFormFields,
  litersText,
  mm3FromLiters,
  reviewToForm,
  validateReviewForm,
  type ReviewForm,
} from './review-form';

const initial: ReviewSetting = {
  ...samplePolicy.settings.REVIEW,
  keywords: ['의료'],
  prohibited_keywords: ['총기'],
};
const base = reviewToForm(initial);
const errorsOf = (patch: Partial<ReviewForm>) => {
  const result = validateReviewForm({ ...base, ...patch }, initial);
  return result.ok ? null : result.errors;
};

describe('레진 탱크 용량 단위 (mm³ ↔ 리터)', () => {
  it('서버 mm³를 리터 글자로 보인다', () => {
    expect(litersText(5_000_000)).toBe('5');
    expect(litersText(2_500_000)).toBe('2.5');
    expect(litersText(1_000)).toBe('0.001');
  });

  it('리터를 mm³ 정수로 바꾼다(소수 3자리까지 부동소수 오차 없이)', () => {
    expect(mm3FromLiters(5)).toBe(5_000_000);
    expect(mm3FromLiters(2.5)).toBe(2_500_000);
    expect(mm3FromLiters(0.001)).toBe(1_000);
    expect(mm3FromLiters(0.007)).toBe(7_000);
    expect(mm3FromLiters(1.005)).toBe(1_005_000);
  });
});

describe('검토 조건 폼', () => {
  it('서버 값을 화면 단위로 보인다 (리터 · 퍼센트)', () => {
    expect(base).toEqual({
      quoteTotalKrw: '3000000',
      itemQuantity: '100',
      resinTankLiters: '5',
      clarificationRounds: '3',
      replyHours: '4',
      tolerancePercent: '10',
    });
  });

  it('고치지 않으면 처음 값 전체를 그대로 보낸다 (키워드 포함)', () => {
    expect(validateReviewForm(base, initial)).toEqual({
      ok: true,
      value: initial,
    });
  });

  it('고친 칸만 서버 단위로 바꾸고 나머지는 처음 값을 둔다', () => {
    const result = validateReviewForm(
      {
        ...base,
        quoteTotalKrw: '5000000',
        itemQuantity: '50',
        resinTankLiters: '2.5',
        clarificationRounds: '5',
        replyHours: '8.5',
        tolerancePercent: '12.5',
      },
      initial,
    );
    expect(result).toEqual({
      ok: true,
      value: {
        ...initial,
        quote_total_krw_gte: 5_000_000,
        item_quantity_gte: 50,
        resin_tank_mm3: 2_500_000,
        ai_clarification_max_rounds: 5,
        reply_target_business_hours: 8.5,
        dimension_tolerance: 0.125,
      },
    });
  });

  it('표시할 때 반올림되는 값은 고치지 않으면 서버 값 그대로 둔다', () => {
    // 0.12345678 → 12.3457%로 보이지만 고치지 않았으니 0.12345678을 유지한다
    const odd = { ...initial, dimension_tolerance: 0.12345678 };
    const result = validateReviewForm(reviewToForm(odd), odd);
    expect(result).toMatchObject({
      ok: true,
      value: { dimension_tolerance: 0.12345678 },
    });
  });

  it('금액 · 수량 기준: 정수만, 금액 0은 가능하고 수량은 1 이상 10,000 이하', () => {
    expect(errorsOf({ quoteTotalKrw: '1.5' })).toEqual({
      quoteTotalKrw: '소수 없이 정수로 입력해주세요.',
    });
    expect(errorsOf({ quoteTotalKrw: '100000001' })).toEqual({
      quoteTotalKrw: '100,000,000 이하로 입력해주세요.',
    });
    expect(errorsOf({ quoteTotalKrw: '100000000' })).toBeNull();
    expect(errorsOf({ quoteTotalKrw: '0' })).toBeNull();
    expect(errorsOf({ itemQuantity: '0' })).toEqual({
      itemQuantity: '0보다 큰 값을 입력해주세요.',
    });
    expect(errorsOf({ itemQuantity: '10001' })).toEqual({
      itemQuantity: '10,000 이하로 입력해주세요.',
    });
    expect(errorsOf({ itemQuantity: '10000' })).toBeNull();
  });

  it('탱크 용량: 0 초과 100 이하, 소수 3자리까지', () => {
    expect(errorsOf({ resinTankLiters: '0' })).toEqual({
      resinTankLiters: '0보다 큰 값을 입력해주세요.',
    });
    expect(errorsOf({ resinTankLiters: '1.0001' })).toEqual({
      resinTankLiters: '소수 3자리까지 입력할 수 있어요.',
    });
    expect(errorsOf({ resinTankLiters: '101' })).toEqual({
      resinTankLiters: '100 이하로 입력해주세요.',
    });
    expect(errorsOf({ resinTankLiters: '100' })).toBeNull();
    expect(errorsOf({ resinTankLiters: '0.001' })).toBeNull();
  });

  it('되물음 최대 횟수: 1~10 정수', () => {
    expect(errorsOf({ clarificationRounds: '0' })).toEqual({
      clarificationRounds: '0보다 큰 값을 입력해주세요.',
    });
    expect(errorsOf({ clarificationRounds: '11' })).toEqual({
      clarificationRounds: '10 이하로 입력해주세요.',
    });
    expect(errorsOf({ clarificationRounds: '2.5' })).toEqual({
      clarificationRounds: '소수 없이 정수로 입력해주세요.',
    });
    expect(errorsOf({ clarificationRounds: '1' })).toBeNull();
    expect(errorsOf({ clarificationRounds: '10' })).toBeNull();
  });

  it('되물음 횟수는 고치지 않아도 검사한다 (옛 스냅샷의 범위 밖 값을 서버가 거절하므로)', () => {
    const legacy = { ...initial, ai_clarification_max_rounds: 0 };
    const result = validateReviewForm(reviewToForm(legacy), legacy);
    expect(result).toEqual({
      ok: false,
      errors: { clarificationRounds: '0보다 큰 값을 입력해주세요.' },
    });
  });

  it('회신 목표 시간: 0 초과 240 이하, 소수 2자리까지', () => {
    expect(errorsOf({ replyHours: '0' })).toEqual({
      replyHours: '0보다 큰 값을 입력해주세요.',
    });
    expect(errorsOf({ replyHours: '240.5' })).toEqual({
      replyHours: '240 이하로 입력해주세요.',
    });
    expect(errorsOf({ replyHours: '1.234' })).toEqual({
      replyHours: '소수 2자리까지 입력할 수 있어요.',
    });
    expect(errorsOf({ replyHours: '0.5' })).toBeNull();
  });

  it('치수 허용 비율: 0~100%, 소수 4자리까지 (0은 허용)', () => {
    expect(errorsOf({ tolerancePercent: '100.5' })).toEqual({
      tolerancePercent: '100 이하로 입력해주세요.',
    });
    expect(errorsOf({ tolerancePercent: '1.23456' })).toEqual({
      tolerancePercent: '소수 4자리까지 입력할 수 있어요.',
    });
    expect(errorsOf({ tolerancePercent: '0' })).toBeNull();
    expect(errorsOf({ tolerancePercent: 'abc' })).toEqual({
      tolerancePercent: '0 이상의 숫자로 입력해주세요.',
    });
  });

  it('여러 칸이 틀리면 한꺼번에 알려 준다', () => {
    expect(
      errorsOf({ quoteTotalKrw: '', itemQuantity: '-1', replyHours: 'x' }),
    ).toEqual({
      quoteTotalKrw: '0 이상의 숫자로 입력해주세요.',
      itemQuantity: '0 이상의 숫자로 입력해주세요.',
      replyHours: '0 이상의 숫자로 입력해주세요.',
    });
  });

  it('바뀐 칸을 알려 준다', () => {
    expect(changedReviewFormFields(base, base)).toEqual([]);
    expect(
      changedReviewFormFields(
        { ...base, resinTankLiters: ' 6 ', replyHours: '4' },
        base,
      ),
    ).toEqual(['resinTankLiters']);
  });
});
