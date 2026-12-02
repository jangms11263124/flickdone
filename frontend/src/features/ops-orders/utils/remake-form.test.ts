import { describe, expect, it } from 'vitest';
import {
  canRemake,
  remakeDoneText,
  selectedItemsTotal,
  validateRemake,
  type RemakeInput,
} from './remake-form';

const ALL = ['ORD-1-01', 'ORD-1-02', 'ORD-1-03'];
const valid: RemakeInput = {
  reason: '  층 분리 불량  ',
  fault: 'COMPANY',
  allItemNos: ALL,
  selectedItemNos: ALL,
  charge: '',
};

describe('재제작 되돌릴 수 있는 상태', () => {
  it.each([
    ['PRINTING', true],
    ['COMPLETED', true],
    ['RECEIVED', false],
    ['REVIEWING', false],
    ['QUEUED', false],
    ['SHIPPED', false],
    ['CANCELLED', false],
    ['REJECTED', false],
  ] as const)('%s → %s', (status, expected) => {
    expect(canRemake({ status })).toBe(expected);
  });
});

describe('재제작 입력 검증', () => {
  it('회사 귀책 전 품목: 사유만 정리해 보내고 itemNos와 청구액은 생략한다', () => {
    expect(validateRemake(valid)).toEqual({
      ok: true,
      body: { toStatus: 'QUEUED', reason: '층 분리 불량', fault: 'COMPANY' },
    });
  });

  it('일부 품목만 고르면 화면 순서대로 itemNos를 보낸다', () => {
    const result = validateRemake({
      ...valid,
      selectedItemNos: ['ORD-1-03', 'ORD-1-01'],
    });
    expect(result.ok && result.body.itemNos).toEqual(['ORD-1-01', 'ORD-1-03']);
  });

  it('고객 귀책 청구액: 쉼표 · 공백을 정리하고, 비우면 보내지 않고, 0은 보낸다', () => {
    const customer = { ...valid, fault: 'CUSTOMER' as const };
    expect(validateRemake({ ...customer, charge: ' 30,000 ' })).toMatchObject({
      ok: true,
      body: { fault: 'CUSTOMER', remakeChargeKrw: 30_000 },
    });
    const blank = validateRemake({ ...customer, charge: '  ' });
    expect(blank.ok && 'remakeChargeKrw' in blank.body).toBe(false);
    expect(validateRemake({ ...customer, charge: '0' })).toMatchObject({
      ok: true,
      body: { remakeChargeKrw: 0 },
    });
  });

  it('회사 귀책이면 적어 둔 청구액을 보내지 않는다(서버가 400)', () => {
    const result = validateRemake({ ...valid, charge: '30000' });
    expect(result.ok && 'remakeChargeKrw' in result.body).toBe(false);
  });

  it('사유 · 귀책 · 품목이 비면 막는다', () => {
    expect(
      validateRemake({
        ...valid,
        reason: '   ',
        fault: '',
        selectedItemNos: [],
      }),
    ).toEqual({
      ok: false,
      errors: {
        reason: '되돌림 사유를 입력해주세요.',
        fault: '귀책을 선택해주세요.',
        items: '재제작할 품목을 골라주세요.',
      },
    });
  });

  it('이 주문에 없는 번호만 골랐으면 품목이 없는 것으로 본다', () => {
    expect(validateRemake({ ...valid, selectedItemNos: ['ORD-9-01'] })).toEqual(
      {
        ok: false,
        errors: { items: '재제작할 품목을 골라주세요.' },
      },
    );
  });

  it.each(['삼만원', '1.5', '-100', '1e3'])(
    '고객 귀책 청구액 %j는 막는다',
    (charge) => {
      expect(validateRemake({ ...valid, fault: 'CUSTOMER', charge })).toEqual({
        ok: false,
        errors: { charge: '추가 청구액은 숫자만 입력해주세요.' },
      });
    },
  );

  it('회사 귀책이면 청구액 칸 오류는 보지 않는다', () => {
    expect(validateRemake({ ...valid, charge: '삼만원' }).ok).toBe(true);
  });
});

describe('고른 품목 합계', () => {
  const items = [
    { itemNo: 'ORD-1-01', lineTotal: 1_000 },
    { itemNo: 'ORD-1-02', lineTotal: 250 },
  ];

  it('고른 품목의 공급가만 더한다', () => {
    expect(selectedItemsTotal(items, ['ORD-1-01', 'ORD-1-02'])).toBe(1_250);
    expect(selectedItemsTotal(items, ['ORD-1-02'])).toBe(250);
    expect(selectedItemsTotal(items, [])).toBe(0);
  });
});

describe('재제작 성공 알림', () => {
  it('귀책에 따라 다음 할 일을 다르게 알린다', () => {
    expect(remakeDoneText('COMPANY')).toContain('다시 출력할 수 있어요');
    expect(remakeDoneText('CUSTOMER')).toContain('추가 청구');
  });
});
