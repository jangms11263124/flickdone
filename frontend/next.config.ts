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
  experimental: {
    // 화면은 모두 요청 때 그린다(app/layout.tsx, CSP nonce). 루트 레이아웃이 요청을 기다려 개발 서버의 '즉시 이동' 검사가
    // 화면마다 "segment was dropped" 오류를 낸다. instant를 직접 적은 구간만 검사한다
    instantInsights: { validationLevel: 'manual-warning' },
  },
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
  redirects() {
    return [
      // `/backoffice`만 치고 들어오면 첫 화면(09 견적 검토)으로 보낸다. 로그인 전이면 그 화면이 백오피스 로그인으로 보낸다
      // (features/auth/utils/login-redirect.ts의 BACKOFFICE_HOME_PATH와 같은 주소)
      {
        source: '/backoffice',
        destination: '/backoffice/ops/reviews',
        permanent: false,
      },
      // 백오피스를 /backoffice 아래로 옮기기 전 주소(/ops, /admin)로 들어오면 새 주소로 넘긴다(즐겨찾기 · 공유한 링크).
      // API의 /api/v1/admin/…과는 겹치지 않는다(source는 주소 맨 앞부터 맞춘다)
      ...['ops', 'admin'].map((section) => ({
        source: `/${section}/:path*`,
        destination: `/backoffice/${section}/:path*`,
        permanent: false,
      })),
    ];
  },
  // 보안 응답 헤더. 다른 사이트 iframe에 끼우는 클릭재킹을 막는다. HSTS는 nginx 몫.
  // CSP(frame-ancestors 포함)는 요청마다 nonce가 달라 src/proxy.ts가 붙인다
  headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin',
          },
          // 마이크는 작품 번호 말하기(음성 인식)용으로 이 사이트만 쓴다. 이 헤더는 첫 문서에만 적용돼
          // 다른 화면에서 클라이언트 이동으로 작품 안내에 들어와도 쓰도록 경로를 나누지 않는다 (리뷰 !422 P2)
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
