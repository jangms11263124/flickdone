import { describe, expect, it } from 'vitest';

import nextConfig from '../next.config';

describe('next.config 보안 응답 헤더', () => {
  it('모든 경로에 보안 헤더 다섯 개를 붙이고, 작품 안내만 이 사이트의 마이크를 허용한다', async () => {
    const rules = await nextConfig.headers?.();

    expect(rules).toEqual([
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin',
          },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=()',
          },
        ],
      },
      {
        source: '/exhibits/:path*',
        headers: [
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(self), geolocation=()',
          },
        ],
      },
    ]);
  });
});
