import { describe, expect, it } from 'vitest';
import { validateRefundComplete } from './refund-complete-form';

const valid = {
  amount: '1,821,160',
  method: ' 계좌이체 ',
  refundedAt: '2026-10-23T11:30',
  memo: '  외부 환불 확인  ',
};

describe('환불 완료 입력 검증', () => {
  it('쉼표 · 공백을 정리해 환불 본문을 만든다(purpose 없음, 시각은 UTC)', () => {
    expect(validateRefundComplete(valid)).toEqual({
      ok: true,
      body: {
        amountKrw: 1_821_160,
        method: '계좌이체',
        refundedAt: '2026-10-23T02:30:00.000Z',
        memo: '외부 환불 확인',
      },
    });
  });

  it('메모가 비어 있으면 보내지 않는다', () => {
    const result = validateRefundComplete({ ...valid, memo: '   ' });
    expect(result.ok).toBe(true);
    expect(result.ok && 'memo' in result.body).toBe(false);
  });

  it.each([
    ['', '환불액을 입력해주세요.'],
    ['백만원', '환불액은 숫자만 입력해주세요.'],
    ['1.5', '환불액은 숫자만 입력해주세요.'],
    ['-100', '환불액은 숫자만 입력해주세요.'],
    ['0', '환불액은 0보다 커야 해요.'],
  ])('환불액 %j는 막는다', (amount, message) => {
    expect(validateRefundComplete({ ...valid, amount })).toEqual({
      ok: false,
      errors: { amount: message },
    });
  });

  it('환불 수단은 공백을 뺀 1~40자다', () => {
    expect(validateRefundComplete({ ...valid, method: '  ' })).toEqual({
      ok: false,
      errors: { method: '환불 수단을 입력해주세요.' },
    });
    expect(
      validateRefundComplete({ ...valid, method: '가'.repeat(41) }),
    ).toEqual({
      ok: false,
      errors: { method: '환불 수단은 40자 이하로 적어주세요.' },
    });
    expect(
      validateRefundComplete({ ...valid, method: '가'.repeat(40) }).ok,
    ).toBe(true);
  });

  it('환불 시각이 비었거나 읽을 수 없으면 막는다', () => {
    for (const refundedAt of ['', '어제', '2026-13-45T99:99']) {
      expect(validateRefundComplete({ ...valid, refundedAt })).toEqual({
        ok: false,
        errors: { refundedAt: '환불 시각을 입력해주세요.' },
      });
    }
  });
});
