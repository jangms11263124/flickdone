import type { NextConfig } from 'next';

// /api/v1 요청을 넘길 백엔드 주소. 빌드할 때 읽힌다 (frontend/README.md)
const API_ORIGIN = process.env.API_ORIGIN || 'http://localhost:3000';

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      '*.css': {
        loaders: ['@tailwindcss/turbopack'],
        as: '*.css',
      },
    },
  },
  // 같은 출처로 백엔드를 부른다. refresh·비회원 쿠키가 SameSite=Strict이고 백엔드에 CORS가 없다
  rewrites() {
    return [
      { source: '/api/v1/:path*', destination: `${API_ORIGIN}/api/v1/:path*` },
    ];
  },
};

export default nextConfig;
