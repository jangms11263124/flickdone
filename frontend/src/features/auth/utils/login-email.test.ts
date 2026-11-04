import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearLoginEmail,
  handOverLoginEmail,
  readLoginEmail,
} from './login-email';

afterEach(() => vi.unstubAllGlobals());

/** 탭 저장소(sessionStorage) 흉내. node 환경이라 테스트마다 붙인다 */
function stubTabStorage() {
  const items = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => items.set(key, value),
    removeItem: (key: string) => items.delete(key),
  });
  return items;
}

describe('가입 → 로그인 이메일 넘기기', () => {
  it('남긴 이메일을 읽고, 지우면 다시 읽히지 않는다', () => {
    stubTabStorage();
    handOverLoginEmail('taken@example.com');

    expect(readLoginEmail()).toBe('taken@example.com');
    clearLoginEmail();
    expect(readLoginEmail()).toBe('');
  });

  it('저장소를 못 쓰면(사생활 보호 모드 등) 오류 없이 빈 값', () => {
    vi.stubGlobal('sessionStorage', {
      getItem: () => {
        throw new Error('막힘');
      },
      setItem: () => {
        throw new Error('막힘');
      },
      removeItem: () => {
        throw new Error('막힘');
      },
    });

    expect(() => handOverLoginEmail('a@example.com')).not.toThrow();
    expect(readLoginEmail()).toBe('');
    expect(() => clearLoginEmail()).not.toThrow();
  });
});
