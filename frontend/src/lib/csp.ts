import {
  KAKAO_POSTCODE_FRAME_ORIGIN,
  KAKAO_POSTCODE_SCRIPT,
} from '@/lib/kakao-postcode';

/**
 * 보안 헤더 CSP(Content-Security-Policy). `src/proxy.ts`가 요청마다 새 nonce로 만든다.
 * 스크립트는 우리 출처 · 이 요청의 nonce · 카카오 우편번호 CDN만 실행한다. XSS로 끼워 넣은 인라인 스크립트나
 * 다른 출처 스크립트가 `/api/v1/auth/refresh`로 토큰을 받아 가지 못하게 하고, 받더라도 우리 출처 · 저장소 밖으로
 * 보내지 못하게 연결 출처(connect-src)도 좁힌다.
 *
 * 새 외부 출처(스크립트 · iframe · 이미지 등)를 쓰면 여기에 더한다. 안 더하면 브라우저가 막고 콘솔에 CSP 위반이 뜬다.
 */

/** 루트 레이아웃이 nonce를 읽는 요청 헤더 (proxy.ts가 넣는다) */
export const NONCE_HEADER = 'x-nonce';

/**
 * 서명 URL 저장소(운영 KakaoCloud Object Storage). 파일 올리기(PUT) · 3D 뷰어 · 생성 미리보기 이미지 ·
 * 작품 녹음 · 파일 받기(iframe)가 이 주소로 바로 간다. 서명 URL이 `STORAGE_PUBLIC_ENDPOINT`(없으면
 * `STORAGE_ENDPOINT`) 주소로 만들어지므로 백엔드 설정과 같아야 한다
 */
export const DEFAULT_STORAGE_ORIGINS: readonly string[] = [
  'https://objectstorage.kr-central-2.kakaocloud.com',
];

/**
 * 저장소 출처 목록. `CSP_STORAGE_ORIGINS`(공백 · 쉼표로 여러 개)를 서버가 요청 때 읽고, 비었거나
 * 쓸 수 있는 주소가 없으면 기본값을 쓴다. 경로 · 쿼리는 버리고 http(s) 출처만 남긴다
 */
export function parseStorageOrigins(value: string | undefined): string[] {
  const origins = (value ?? '')
    .split(/[\s,]+/)
    .filter(Boolean)
    .flatMap((entry) => {
      try {
        const url = new URL(entry);
        return url.protocol === 'https:' || url.protocol === 'http:'
          ? [url.origin]
          : [];
      } catch {
        return [];
      }
    });
  return origins.length > 0 ? origins : [...DEFAULT_STORAGE_ORIGINS];
}

/** 요청마다 새로 만드는 nonce. 맞히지 못하게 16바이트 무작위 값을 base64로 쓴다 */
export function createNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCodePoint(...bytes));
}

type ContentSecurityPolicyOptions = {
  nonce: string;
  /** 개발 서버(next dev)만 푸는 것이 있다 */
  isDev: boolean;
  storageOrigins: readonly string[];
};

export function buildContentSecurityPolicy({
  nonce,
  isDev,
  storageOrigins,
}: ContentSecurityPolicyOptions): string {
  const kakaoScript = new URL(KAKAO_POSTCODE_SCRIPT).origin;
  // 카카오는 검색 화면을 지금 화면과 같은 스킴으로 연다(로컬 http 화면이면 http). 스킴 없이 적으면
  // https 화면에서는 https만, http 화면에서는 http · https를 허용한다
  const kakaoFrame = new URL(KAKAO_POSTCODE_FRAME_ORIGIN).host;
  const storage = storageOrigins.join(' ');
  const scriptSources = [`'self'`, `'nonce-${nonce}'`, kakaoScript];
  // 개발 서버의 React가 서버 오류 위치를 브라우저에 보여 주려고 eval을 쓴다. 운영 빌드는 쓰지 않는다
  if (isDev) scriptSources.push(`'unsafe-eval'`);
  return [
    `default-src 'self'`,
    `script-src ${scriptSources.join(' ')}`,
    // 인라인 style 속성(팝오버 위치 등)과 카카오 검색 화면 크기 조정이 쓴다. 스타일로는 스크립트를 실행할 수 없다
    `style-src 'self' 'unsafe-inline'`,
    // blob: 고객이 고른 파일을 올리기 전에 3D로 그린다 · data: 작은 아이콘
    `img-src 'self' data: blob: ${storage}`,
    `font-src 'self'`,
    `connect-src 'self' blob: ${storage}`,
    `media-src 'self' ${storage}`,
    // 카카오 주소 검색 화면, 저장소 서명 URL 파일 받기(lib/save-file.ts의 보이지 않는 iframe)
    `frame-src ${kakaoFrame} ${storage}`,
    `object-src 'none'`,
    `base-uri 'none'`,
    `form-action 'self'`,
    // 다른 사이트 iframe에 끼우는 클릭재킹을 막는다
    `frame-ancestors 'none'`,
  ].join('; ');
}
