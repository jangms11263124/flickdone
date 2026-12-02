import { describe, expect, it } from 'vitest';
import {
  PHONE_FORMAT_MESSAGE,
  profilePatch,
  profileValues,
  validateProfile,
} from './profile-form';

const user = { name: '김오리', phone: '010-1234-5678' };

describe('profileValues', () => {
  it('비어 있는 항목(null)은 빈 칸으로 연다', () => {
    expect(profileValues({ name: null, phone: null })).toEqual({
      name: '',
      phone: '',
    });
    expect(profileValues(user)).toEqual(user);
  });
});

describe('하이픈 없이 저장한 연락처 (5차 QA 1번)', () => {
  const plain = { name: '김오리', phone: '01012345678' };

  it('고치기 칸은 하이픈을 넣은 꼴로 연다', () => {
    expect(profileValues(plain).phone).toBe('010-1234-5678');
  });

  it('하이픈만 다르면 바뀐 것이 아니라 보내지 않는다', () => {
    expect(profilePatch(plain, profileValues(plain))).toBe(null);
    expect(validateProfile(profileValues(plain), plain)).toEqual({});
  });

  it('번호를 바꾸면 하이픈 꼴 그대로 보낸다', () => {
    expect(
      profilePatch(plain, { name: plain.name, phone: '010-9876-5432' }),
    ).toEqual({ phone: '010-9876-5432' });
  });
});

describe('profilePatch', () => {
  it('바뀐 항목만 앞뒤 공백을 빼고 보낸다', () => {
    expect(
      profilePatch(user, { name: '  박오리 ', phone: user.phone }),
    ).toEqual({ name: '박오리' });
  });

  it('비운 항목은 보내지 않는다(이름 · 연락처는 비울 수 없다, 2차 QA 24)', () => {
    expect(profilePatch(user, { name: user.name, phone: '   ' })).toBe(null);
  });

  it('없던 항목을 채우면 보낸다', () => {
    expect(
      profilePatch({ name: null, phone: null }, { name: '김오리', phone: '' }),
    ).toEqual({ name: '김오리' });
  });

  it('바뀐 것이 없으면(공백만 다름 포함) null — 빈 본문은 서버가 400으로 거절한다', () => {
    expect(profilePatch(user, { name: '김오리 ', phone: user.phone })).toBe(
      null,
    );
    expect(
      profilePatch(
        { name: null, phone: null },
        profileValues({ name: null, phone: null }),
      ),
    ).toBe(null);
  });
});

describe('validateProfile', () => {
  it('이름 · 연락처를 비우면 칸마다 입력 안내 (2차 QA 24)', () => {
    expect(validateProfile({ name: ' ', phone: '' }, user)).toEqual({
      name: '이름을 입력해주세요.',
      phone: '연락처를 입력해주세요.',
    });
  });

  it('원래 비어 있던 칸(운영자 이름 등)은 고치지 않았으면 막지 않는다', () => {
    expect(
      validateProfile(
        { name: '', phone: '010-1234-5678' },
        { name: null, phone: '010-1234-5678' },
      ),
    ).toEqual({});
  });

  it('연락처는 주문의 받는 분 연락처와 같은 국내 번호만 받는다(하이픈 허용)', () => {
    for (const phone of [
      '010-1234-5678',
      '01012345678',
      '02-123-4567',
      '031-123-4567',
      '070-1234-5678',
      ' 010-1234-5678 ',
    ]) {
      expect(validateProfile({ name: '김오리', phone })).toEqual({});
    }
    for (const phone of [
      '010-abcd',
      '+82 10 1234 5678',
      '(02) 123-4567',
      '010 1234 5678',
      '012-1234-5678',
    ]) {
      expect(validateProfile({ name: '김오리', phone })).toEqual({
        phone: PHONE_FORMAT_MESSAGE,
      });
    }
  });

  it('예전 규칙으로 저장한 연락처는 고치지 않았으면 막지 않고, 고치면 본다', () => {
    const original = { name: '박오리', phone: '+82 10 1234 5678' };
    expect(
      validateProfile(
        { name: '박오리', phone: ' +82 10 1234 5678 ' },
        original,
      ),
    ).toEqual({});
    expect(
      validateProfile({ name: '박오리', phone: '+82 10 1234 9999' }, original),
    ).toEqual({ phone: PHONE_FORMAT_MESSAGE });
  });
});
