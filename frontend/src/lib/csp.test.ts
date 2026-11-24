import { describe, expect, it } from 'vitest';
import {
  buildContentSecurityPolicy,
  createNonce,
  DEFAULT_STORAGE_ORIGINS,
  parseStorageOrigins,
} from './csp';

/** 'script-src a b; img-src c' → { 'script-src': ['a', 'b'], 'img-src': ['c'] } */
function directives(policy: string): Record<string, string[]> {
  return Object.fromEntries(
    policy.split('; ').map((part) => {
      const [name, ...sources] = part.split(' ');
      return [name, sources];
    }),
  );
}

const STORAGE = 'https://objectstorage.kr-central-2.kakaocloud.com';

describe('buildContentSecurityPolicy', () => {
  const production = directives(
    buildContentSecurityPolicy({
      nonce: 'abc123',
      isDev: false,
      storageOrigins: [STORAGE],
    }),
  );

  it('스크립트는 우리 출처 · 이 요청의 nonce · 카카오 우편번호 CDN만 실행한다', () => {
    expect(production['script-src']).toEqual([
      "'self'",
      "'nonce-abc123'",
      'https://t1.kakaocdn.net',
    ]);
  });

  it('운영은 인라인 스크립트 · eval을 열지 않는다', () => {
    const all = Object.values(production).flat();
    expect(all).not.toContain("'unsafe-eval'");
    expect(production['script-src']).not.toContain("'unsafe-inline'");
    expect(production['script-src']).not.toContain("'strict-dynamic'");
  });

  it('플러그인 · base 태그 · 다른 사이트 폼 제출 · 다른 사이트 iframe 끼우기를 막는다', () => {
    expect(production['object-src']).toEqual(["'none'"]);
    expect(production['base-uri']).toEqual(["'none'"]);
    expect(production['form-action']).toEqual(["'self'"]);
    expect(production['frame-ancestors']).toEqual(["'none'"]);
    expect(production['default-src']).toEqual(["'self'"]);
  });

  it('저장소 서명 URL로 바로 가는 올리기 · 3D 뷰어 · 이미지 · 녹음 · 받기만 저장소 출처를 연다', () => {
    expect(production['connect-src']).toEqual(["'self'", 'blob:', STORAGE]);
    expect(production['img-src']).toEqual([
      "'self'",
      'data:',
      'blob:',
      STORAGE,
    ]);
    expect(production['media-src']).toEqual(["'self'", STORAGE]);
    expect(production['font-src']).toEqual(["'self'"]);
  });

  it('카카오 검색 화면 iframe은 스킴 없이 연다(https 화면은 https만, 로컬 http 화면은 http도)', () => {
    // 카카오는 검색 화면을 지금 화면과 같은 스킴으로 연다. https://로 적으면 로컬 http 개발 서버에서 막힌다
    expect(production['frame-src']).toEqual([
      'postcode.map.kakao.com',
      STORAGE,
    ]);
  });

  it('개발 서버만 eval을 연다(React 오류 위치 표시)', () => {
    const dev = directives(
      buildContentSecurityPolicy({
        nonce: 'abc123',
        isDev: true,
        storageOrigins: [STORAGE],
      }),
    );
    expect(dev['script-src']).toEqual([
      "'self'",
      "'nonce-abc123'",
      'https://t1.kakaocdn.net',
      "'unsafe-eval'",
    ]);
  });
});

describe('parseStorageOrigins', () => {
  it('비었으면 운영 저장소 출처를 쓴다', () => {
    expect(parseStorageOrigins(undefined)).toEqual(DEFAULT_STORAGE_ORIGINS);
    expect(parseStorageOrigins('  ')).toEqual(DEFAULT_STORAGE_ORIGINS);
  });

  it('공백 · 쉼표로 여러 개를 받고 경로 · 쿼리는 버린다', () => {
    expect(
      parseStorageOrigins(
        'http://127.0.0.1:9000/bucket?x=1, https://storage.example.com',
      ),
    ).toEqual(['http://127.0.0.1:9000', 'https://storage.example.com']);
  });

  it('http(s)가 아닌 값 · 주소가 아닌 값은 버리고, 남는 게 없으면 기본값을 쓴다', () => {
    expect(
      parseStorageOrigins("javascript:alert(1) 'unsafe-inline' *"),
    ).toEqual(DEFAULT_STORAGE_ORIGINS);
  });
});

describe('createNonce', () => {
  it('요청마다 다른 base64 값을 만든다', () => {
    const first = createNonce();
    expect(first).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(createNonce()).not.toBe(first);
  });
});
