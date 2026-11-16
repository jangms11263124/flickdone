import type { NextConfig } from 'next';

/**
 * `/api/v1` 요청을 넘길 백엔드 주소. 빌드할 때 읽힌다 (frontend/README.md "API 요청·로그인 상태").
 * - 개발 서버: 기본 http://localhost:3000. 백엔드에 CORS가 없고 refresh 쿠키가 SameSite=Strict라 같은 출처로 부른다
 * - 운영 빌드: 기본은 넘기지 않는다. 앞단(nginx)이 /api/v1을 백엔드로 바로 보내야 백엔드가 실제 사용자 IP를 본다.
 *   Next 프록시는 X-Forwarded-For를 붙이지 않아, 거치면 IP별 가입·로그인 제한이 서비스 전체에 걸린다
 */
const API_ORIGIN =
  process.env.API_ORIGIN ||
  (process.env.NODE_ENV === 'production' ? '' : 'http://localhost:3000');

const nextConfig: NextConfig = {
  output: 'standalone',
  // 개발 서버의 왼쪽 아래 Next 표시를 끈다(작품 안내 등 화면을 가린다). 오류 화면은 그대로 뜬다
  devIndicators: false,
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      // Tailwind 변환은 전역 스타일에만 적용하고 CSS 모듈은 Turbopack이 직접 처리한다.
      'globals.css': {
        loaders: ['@tailwindcss/turbopack'],
        as: '*.css',
      },
    },
  },
  rewrites() {
    if (!API_ORIGIN) return [];
    return [
      { source: '/api/v1/:path*', destination: `${API_ORIGIN}/api/v1/:path*` },
    ];
  },
  // 보안 응답 헤더. 다른 사이트 iframe에 끼우는 클릭재킹을 막는다. HSTS는 nginx 몫
  headers() {
    return [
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
      // 작품 번호 말하기(브라우저 음성 인식)는 이 사이트에서만 마이크를 쓴다. 같은 이름의 헤더는 뒤 규칙이 이긴다
      {
        source: '/exhibits/:path*',
        headers: [
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(self), geolocation=()',
          },
        ],
      },
    ];
  },
};

export default nextConfig;
