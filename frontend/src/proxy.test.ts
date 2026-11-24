import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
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
});

/** Next가 실제로 쓰는 매칭 규칙으로 이 주소에 proxy가 도는지 본다 */
const runsOn = (url: string, headers?: Record<string, string>) =>
  unstable_doesMiddlewareMatch({ config, url, headers });

describe('proxy가 도는 주소', () => {
  it('화면 주소(동적 경로 포함)에는 돈다', () => {
    for (const url of [
      '/',
      '/login',
      '/quote/new',
      '/quotes/Q-261124-0001',
      '/quotes/Q-261124-0001/edit',
      '/quotes/Q-261124-0001/order',
      '/orders/ORD-261124-0001',
      '/tactilemuseum/12',
      '/exhibits',
      '/backoffice/ops/orders/ORD-261124-0001',
      '/backoffice/admin/users',
      '/dev/model-viewer',
    ]) {
      expect(runsOn(url), url).toBe(true);
    }
  });

  it('API · 빌드 파일 · 앱 아이콘에는 돌지 않는다', () => {
    for (const url of [
      '/api/v1/auth/refresh',
      '/_next/static/chunks/a.js',
      '/_next/image?url=%2Fmuseum%2Ftactile-concept.png&w=828&q=75',
      '/favicon.ico',
      '/icon.svg',
      '/apple-icon.png',
    ]) {
      expect(runsOn(url), url).toBe(false);
    }
  });

  it('public/ 정적 파일(이미지 · 3D 샘플)에는 돌지 않는다', () => {
    for (const url of [
      '/landing/05-object.png',
      '/landing/hero.webp',
      '/landing/sample.stl',
      '/samples/viewer/orientation-chair.glb',
      '/samples/viewer/orientation-chair.obj',
      '/icons/kakao.svg',
      '/museum/tactile-concept.png',
    ]) {
      expect(runsOn(url), url).toBe(false);
    }
  });

  it('링크 미리 받기(HTML 아님)에는 돌지 않는다', () => {
    expect(runsOn('/quote/new', { 'next-router-prefetch': '1' })).toBe(false);
    expect(runsOn('/quote/new', { purpose: 'prefetch' })).toBe(false);
  });
});
