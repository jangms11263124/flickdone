import 'client-only'; // 로그인 토큰을 쓰는 요청이라 브라우저에서만 (access-token.ts 참고)
import { ApiError, NETWORK_ERROR } from './api-error';
import { withTokenRenewal } from './client';
import { readBody, send } from './http';

export type DownloadedFile = {
  blob: Blob;
  /** Content-Disposition의 파일 이름. 헤더가 없거나 읽을 수 없으면 null */
  fileName: string | null;
};

/**
 * 파일 받기 (견적서 · 주문서 PDF, docs/api.md 7장 'PDF 공통'). apiRequest와 같은 인증 · 토큰 갱신 규칙으로 GET을 보낸다.
 * 회원은 로그인 토큰을 헤더로 보내야 해서 링크(<a href>)로 바로 열지 않고 받아서 저장한다(save-file.ts).
 * 성공이면 본문을 Blob으로 돌려주고, 실패는 apiRequest와 같은 ApiError를 던진다
 */
export async function apiDownload(
  path: string,
  { signal }: { signal?: AbortSignal } = {},
): Promise<DownloadedFile> {
  return withTokenRenewal(async (token) => {
    const headers = new Headers({ Accept: '*/*' });
    if (token) headers.set('Authorization', `Bearer ${token}`);
    const response = await send(path, { method: 'GET', headers, signal });
    if (!response.ok) return readBody<never>(response);
    const fileName = fileNameFromDisposition(
      response.headers.get('Content-Disposition'),
    );
    try {
      return { blob: await response.blob(), fileName };
    } catch (cause) {
      // 본문을 받는 중에 끊기면 요청이 닿지 못한 것과 같게 알린다
      if (cause instanceof DOMException && cause.name === 'AbortError') {
        throw cause;
      }
      throw new ApiError(0, NETWORK_ERROR, '서버에 연결할 수 없습니다.');
    }
  });
}

// UTF-8'언어'이름 — 언어 칸은 비어 있거나 ko 같은 값이 온다(RFC 5987)
const EXTENDED_NAME = /filename\*\s*=\s*UTF-8'[^']*'([^;]+)/i;
const QUOTED_NAME = /filename\s*=\s*"([^"]*)"/i;
const BARE_NAME = /filename\s*=\s*([^;"]+)/i;

/**
 * Content-Disposition의 파일 이름. 한글 이름을 담는 filename*(UTF-8)을 먼저 읽고, 없으면 filename을 읽는다(RFC 6266).
 * 경로 구분자는 지워 이름만 남긴다. 비었으면 null
 */
export function fileNameFromDisposition(header: string | null): string | null {
  if (!header) return null;
  const extended = EXTENDED_NAME.exec(header)?.[1];
  if (extended) {
    try {
      return baseName(decodeURIComponent(extended.trim()));
    } catch {
      // 인코딩이 잘못되면 filename으로 넘어간다
    }
  }
  const plain = QUOTED_NAME.exec(header)?.[1] ?? BARE_NAME.exec(header)?.[1];
  return plain ? baseName(plain.trim()) : null;
}

function baseName(name: string): string | null {
  const base = name.split(/[/\\]/).pop()?.trim();
  return base ? base : null;
}
