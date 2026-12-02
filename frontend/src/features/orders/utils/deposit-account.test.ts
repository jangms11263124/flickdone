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

  it('설정값이 없으면 시연용 계좌(5차 QA)를 쓴다', () => {
    expect(TEMPORARY_DEPOSIT_ACCOUNT).toEqual({
      bank: '지역농축협',
      accountNumber: '123-4567-8901-23',
      holder: '김싸피',
    });
  });
});

describe('depositAccountText', () => {
  it('은행과 계좌번호를 한 칸 띄워 잇는다', () => {
    expect(depositAccountText(TEMPORARY_DEPOSIT_ACCOUNT)).toBe(
      '지역농축협 123-4567-8901-23',
    );
  });
});
