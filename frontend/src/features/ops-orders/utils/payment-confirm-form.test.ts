import { describe, expect, it } from 'vitest';
import {
  kstInputToIso,
  nowAsKstInput,
  parseAmount,
  PAYMENT_METHOD_MAX,
  validatePaymentConfirm,
  type PaymentConfirmInput,
} from './payment-confirm-form';

const NOW = new Date('2026-11-06T05:30:20Z'); // 한국 시간 2026-11-06 14:30
const valid: PaymentConfirmInput = {
  amount: '1821160',
  method: '계좌이체',
  paidAt: '2026-10-21T11:10',
  memo: '',
};

describe('입금 시각 변환', () => {
  it('지금을 한국 시간 입력란 값으로 만든다 (초는 버린다)', () => {
    expect(nowAsKstInput(NOW)).toBe('2026-11-06T14:30');
    // UTC 날짜가 하루 앞이어도 한국 날짜로
    expect(nowAsKstInput(new Date('2026-11-05T16:05:00Z'))).toBe(
      '2026-11-06T01:05',
    );
  });

  it('한국 시간 입력을 UTC ISO로 바꾼다', () => {
    expect(kstInputToIso('2026-10-21T11:10')).toBe('2026-10-21T02:10:00.000Z');
    expect(kstInputToIso('2026-10-21T11:10:45')).toBe(
      '2026-10-21T02:10:45.000Z',
    );
    expect(kstInputToIso('2026-01-01T00:00')).toBe('2025-12-31T15:00:00.000Z');
  });

  it.each(['', '2026-10-21', '2026-10-21 11:10', '2026-13-45T99:99', 'x'])(
    '읽을 수 없는 입력(%j)은 null',
    (value) => {
      expect(kstInputToIso(value)).toBeNull();
    },
  );
});

describe('입금액 읽기', () => {
  it.each([
    ['1821160', 1_821_160],
    ['1,821,160', 1_821_160],
    ['  500 ', 500],
    ['0', 0],
  ])('%j → %i', (text, expected) => {
    expect(parseAmount(text)).toBe(expected);
  });

  it.each(['', 'abc', '1.5', '-5', '1 000', '12원', '9007199254740993'])(
    '숫자만 있는 안전한 정수가 아니면(%j) null',
    (text) => {
      expect(parseAmount(text)).toBeNull();
    },
  );
});

describe('입금 확인 입력 검증', () => {
  it('올바르면 주문 대금(ORDER) 요청 본문을 만든다. 메모가 비면 보내지 않는다', () => {
    expect(validatePaymentConfirm(valid)).toEqual({
      ok: true,
      body: {
        amountKrw: 1_821_160,
        method: '계좌이체',
        paidAt: '2026-10-21T02:10:00.000Z',
        purpose: 'ORDER',
      },
    });
  });

  it('재제작 추가 청구(REMAKE)로 확인하면 본문 purpose가 REMAKE다. 나머지 검증은 같다', () => {
    expect(validatePaymentConfirm(valid, 'REMAKE')).toEqual({
      ok: true,
      body: {
        amountKrw: 1_821_160,
        method: '계좌이체',
        paidAt: '2026-10-21T02:10:00.000Z',
        purpose: 'REMAKE',
      },
    });
    expect(validatePaymentConfirm({ ...valid, amount: '0' }, 'REMAKE')).toEqual(
      {
        ok: false,
        errors: { amount: '입금액은 0보다 커야 해요.' },
      },
    );
  });

  it('쉼표 · 앞뒤 공백을 정리하고 메모는 공백을 뺀 채 보낸다', () => {
    const result = validatePaymentConfirm({
      ...valid,
      amount: ' 1,821,160 ',
      method: '  계좌이체  ',
      memo: '  입금자명 확인  ',
    });
    expect(result).toMatchObject({
      ok: true,
      body: { amountKrw: 1_821_160, method: '계좌이체', memo: '입금자명 확인' },
    });
  });

  it('입금액: 비었거나 숫자가 아니거나 0이면 안내한다. 청구 금액과 같은지는 서버가 판단한다', () => {
    const errorOf = (amount: string) => {
      const result = validatePaymentConfirm({ ...valid, amount });
      return result.ok ? null : result.errors.amount;
    };
    expect(errorOf('')).toBe('입금액을 입력해주세요.');
    expect(errorOf('백만원')).toBe('입금액은 숫자만 입력해주세요.');
    expect(errorOf('0')).toBe('입금액은 0보다 커야 해요.');
    expect(errorOf('1821160')).toBeNull();
    // 청구 금액과 다른 양수도 그대로 서버에 보낸다 (PAYMENT_AMOUNT_MISMATCH는 서버 응답으로 안내)
    expect(errorOf('1821159')).toBeNull();
  });

  it(`결제 수단: 공백뿐이면 안내하고 ${PAYMENT_METHOD_MAX}자까지 받는다`, () => {
    const errorOf = (method: string) => {
      const result = validatePaymentConfirm({ ...valid, method });
      return result.ok ? null : result.errors.method;
    };
    expect(errorOf('   ')).toBe('결제 수단을 입력해주세요.');
    expect(errorOf('가'.repeat(PAYMENT_METHOD_MAX + 1))).toBe(
      '결제 수단은 40자 이하로 적어주세요.',
    );
    expect(errorOf('가'.repeat(PAYMENT_METHOD_MAX))).toBeNull();
    // 앞뒤 공백은 서버처럼 뺀 뒤 센다
    expect(errorOf(` ${'가'.repeat(PAYMENT_METHOD_MAX)} `)).toBeNull();
  });

  it('입금 시각: 비었거나 읽을 수 없으면 안내한다', () => {
    const errorOf = (paidAt: string) => {
      const result = validatePaymentConfirm({ ...valid, paidAt });
      return result.ok ? null : result.errors.paidAt;
    };
    expect(errorOf('')).toBe('입금 시각을 입력해주세요.');
    expect(errorOf('2026-13-45T99:99')).toBe('입금 시각을 입력해주세요.');
    expect(errorOf('2026-11-06T14:30')).toBeNull();
  });

  it('여러 칸이 틀리면 한꺼번에 알려 준다', () => {
    const result = validatePaymentConfirm({
      amount: '',
      method: '',
      paidAt: '',
      memo: '',
    });
    expect(result).toEqual({
      ok: false,
      errors: {
        amount: '입금액을 입력해주세요.',
        method: '결제 수단을 입력해주세요.',
        paidAt: '입금 시각을 입력해주세요.',
      },
    });
  });
});
