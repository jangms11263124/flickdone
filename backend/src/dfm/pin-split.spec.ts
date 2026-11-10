import Decimal from 'decimal.js';
import { assessPinSplit } from './pin-split';

const limit = new Decimal('0.3');
const split = (state: unknown, p01State: unknown, width: unknown = null) => ({
  state,
  p01State,
  minimumPinWidthMm: width,
});

describe('S15P31D110-331 핀 분리 요약 → 미측정 미세 피처 종류 (DFM-11)', () => {
  it.each([
    ['NOT_NEEDED', 'NOT_APPLIED'],
    ['NO_PIN', 'NOT_APPLIED'],
    ['ABANDONED', 'NOT_APPLIED'],
    ['NOT_NEEDED', 'NOT_NEEDED'],
  ])('%s·%s → 뺀 핀 없음', (state, p01) => {
    expect(assessPinSplit(split(state, p01), limit)).toEqual({
      kind: 'NO_PIN_REMOVED',
    });
  });

  it.each([
    ['APPLIED', 'APPLIED'],
    ['APPLIED', 'NOT_NEEDED'],
    ['APPLIED', 'ABANDONED'],
    ['NOT_NEEDED', 'APPLIED'],
    ['APPLIED', 'SOMETHING_NEW'],
    ['APPLIED', null],
  ])('%s·%s → 핀 있음', (state, p01) => {
    expect(assessPinSplit(split(state, p01, 0.145), limit)).toEqual({
      kind: 'PIN',
      belowLimitMm: new Decimal(0.145),
    });
  });

  it.each([
    [0.29, new Decimal(0.29)],
    [0.3, null], // 기준과 같으면 숫자를 쓰지 않는다
    [0.35, null],
    [null, null],
  ])('굵기 %s → 기준 미만일 때만 숫자', (width, below) => {
    expect(assessPinSplit(split('APPLIED', 'APPLIED', width), limit)).toEqual({
      kind: 'PIN',
      belowLimitMm: below,
    });
  });

  it.each([
    ['저장 전 분석', null],
    ['키 없음', undefined],
    ['빈 객체', {}],
    ['p01State 없음', { state: 'NOT_NEEDED', minimumPinWidthMm: null }],
    ['국소 null', split(null, 'NOT_APPLIED')],
    ['p01 null', split('NOT_NEEDED', null)],
    ['처음 보는 값', split('SOMETHING_NEW', 'NOT_APPLIED')],
    ['형식 오류 상태', split(1, 'NOT_APPLIED')],
    ['0 굵기', split('APPLIED', 'APPLIED', 0)],
    ['문자열 굵기', split('APPLIED', 'APPLIED', '0.1')],
  ])('%s → null (지금처럼 동의)', (_name, value) => {
    expect(assessPinSplit(value, limit)).toBeNull();
  });
});
