import { describe, expect, it } from 'vitest';
import {
  TEMPORARY_DEPOSIT_ACCOUNT,
  depositAccount,
  depositAccountText,
} from './deposit-account';

describe('depositAccount', () => {
  it('셋 다 있으면 설정값을 앞뒤 공백 없이 쓴다', () => {
    expect(
      depositAccount({
        bank: ' 시험은행 ',
        accountNumber: '111-2222-3333',
        holder: '플릭던 ',
      }),
    ).toEqual({
      bank: '시험은행',
      accountNumber: '111-2222-3333',
      holder: '플릭던',
    });
  });

  it('하나라도 비면 셋 다 임시 계좌로 둔다', () => {
    const full = {
      bank: '시험은행',
      accountNumber: '111-2222-3333',
      holder: '플릭던',
    };
    for (const key of ['bank', 'accountNumber', 'holder'] as const) {
      expect(depositAccount({ ...full, [key]: undefined })).toEqual(
        TEMPORARY_DEPOSIT_ACCOUNT,
      );
      expect(depositAccount({ ...full, [key]: '  ' })).toEqual(
        TEMPORARY_DEPOSIT_ACCOUNT,
      );
    }
  });

  it('설정값이 없는 빌드(시험 환경)는 임시 계좌를 쓴다', () => {
    expect(depositAccount()).toEqual(TEMPORARY_DEPOSIT_ACCOUNT);
  });

  it('임시 계좌는 0으로만 채워 실제 계좌처럼 보이지 않는다', () => {
    const digits = Object.values(TEMPORARY_DEPOSIT_ACCOUNT)
      .join('')
      .replace(/\D/g, '');
    expect(digits).toMatch(/^0+$/);
  });
});

describe('depositAccountText', () => {
  it('은행과 계좌번호를 한 칸 띄워 잇는다', () => {
    expect(depositAccountText(TEMPORARY_DEPOSIT_ACCOUNT)).toBe(
      '0000은행 000-0000-0000-00',
    );
  });
});
