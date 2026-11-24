import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { config, proxy } from './proxy';

afterEach(() => {
  vi.unstubAllEnvs();
});

/** NextResponse.next({ request: { headers } })가 Next에 넘기는 요청 헤더 */
function forwardedHeader(response: Response, name: string): string | null {
  return response.headers.get(`x-middleware-request-${name.toLowerCase()}`);
}

function nonceOf(policy: string | null): string | undefined {
  return /'nonce-([^']+)'/.exec(policy ?? '')?.[1];
}

describe('proxy CSP', () => {
  it('요청마다 새 nonce로 CSP를 붙이고, 같은 값을 요청 헤더로 Next · 루트 레이아웃에 넘긴다', () => {
    const first = proxy(new NextRequest('http://localhost/quote/new'));
    const second = proxy(new NextRequest('http://localhost/quote/new'));

    const policy = first.headers.get('Content-Security-Policy');
    const nonce = nonceOf(policy);
    expect(nonce).toBeTruthy();
    expect(forwardedHeader(first, 'Content-Security-Policy')).toBe(policy);
    expect(forwardedHeader(first, 'x-nonce')).toBe(nonce);
    expect(nonceOf(second.headers.get('Content-Security-Policy'))).not.toBe(
      nonce,
    );
  });

  it('브라우저가 보낸 nonce · CSP 요청 헤더는 덮어쓴다', () => {
    const response = proxy(
      new NextRequest('http://localhost/login', {
        headers: {
          'x-nonce': 'attacker',
          'content-security-policy': "script-src 'nonce-attacker'",
        },
      }),
    );

    const nonce = nonceOf(response.headers.get('Content-Security-Policy'));
    expect(nonce).not.toBe('attacker');
    expect(forwardedHeader(response, 'x-nonce')).toBe(nonce);
    expect(nonceOf(forwardedHeader(response, 'Content-Security-Policy'))).toBe(
      nonce,
    );
  });

  it('저장소 출처는 CSP_STORAGE_ORIGINS를 요청 때 읽는다', () => {
    vi.stubEnv('CSP_STORAGE_ORIGINS', 'https://storage.example.com');

    const policy = proxy(
      new NextRequest('http://localhost/orders/ORD-1'),
    ).headers.get('Content-Security-Policy');

    expect(policy).toContain(
      "connect-src 'self' blob: https://storage.example.com;",
    );
  });

  it('API · 빌드 파일 · 아이콘 · 링크 미리 받기에는 붙이지 않는다', () => {
    const [rule] = config.matcher;
    const pattern = new RegExp(`^${rule.source}$`);

    for (const path of ['/', '/quote/new', '/backoffice/ops/reviews']) {
      expect(pattern.test(path)).toBe(true);
    }
    for (const path of [
      '/api/v1/auth/refresh',
      '/_next/static/chunks/a.js',
      '/_next/image',
      '/favicon.ico',
      '/icon.svg',
      '/apple-icon.png',
    ]) {
      expect(pattern.test(path)).toBe(false);
    }
    expect(rule.missing).toContainEqual({
      type: 'header',
      key: 'next-router-prefetch',
    });
  });
});
