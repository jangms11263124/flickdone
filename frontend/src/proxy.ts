import { NextResponse, type NextRequest } from 'next/server';
import {
  buildContentSecurityPolicy,
  createNonce,
  NONCE_HEADER,
  parseStorageOrigins,
} from '@/lib/csp';

/**
 * 화면 요청마다 새 nonce로 CSP를 만들어 응답 헤더에 붙인다(lib/csp.ts).
 * 요청 헤더에도 같은 CSP를 넣으면 Next가 거기서 nonce를 읽어 프레임워크 스크립트에 붙이고,
 * 루트 레이아웃은 x-nonce로 테마 스크립트에 붙인다. 브라우저가 보낸 같은 이름의 요청 헤더는 덮어쓴다
 */
export function proxy(request: NextRequest) {
  const nonce = createNonce();
  const policy = buildContentSecurityPolicy({
    nonce,
    isDev: process.env.NODE_ENV === 'development',
    storageOrigins: parseStorageOrigins(process.env.CSP_STORAGE_ORIGINS),
  });

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(NONCE_HEADER, nonce);
  requestHeaders.set('Content-Security-Policy', policy);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('Content-Security-Policy', policy);
  return response;
}

export const config = {
  matcher: [
    {
      // 화면(HTML)과 화면 이동 데이터만. API(nginx가 백엔드로 바로 보냄) · 빌드 파일 · 정적 파일은 뺀다.
      // 정적 파일은 public/(이미지 · 3D 샘플)과 앱 아이콘이다. 확장자로 가른다(화면 주소에는 확장자가 없다).
      // 링크 미리 받기는 HTML이 아니라 nonce가 필요 없어 뺀다(Next CSP 안내).
      // Next가 빌드 때 그대로 읽어야 해서 상수로 빼지 않는다
      source:
        '/((?!api/|_next/static|_next/image|.*\\.(?:png|jpe?g|gif|webp|avif|svg|ico|stl|obj|glb|gltf|mp3|wav|mp4|webm|woff2?|txt|xml|json|webmanifest)$).*)', // NOSONAR: String.raw(태그 템플릿)는 Next가 config를 정적으로 읽지 못한다
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
