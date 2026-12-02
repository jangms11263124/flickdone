import { describe, expect, it } from 'vitest';

import nextConfig from '../next.config';

describe('next.config 보안 응답 헤더', () => {
  // CSP는 요청마다 nonce가 달라 proxy.ts가 붙인다(proxy.test.ts)
  it('모든 경로에 보안 헤더 네 개를 붙이고, 마이크는 이 사이트만 허용한다', async () => {
    const rules = await nextConfig.headers?.();

    expect(rules).toEqual([
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin',
          },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(self), geolocation=()',
          },
        ],
      },
    ]);
  });
});
