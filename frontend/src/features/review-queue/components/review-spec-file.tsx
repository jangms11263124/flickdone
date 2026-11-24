'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { fetchFileDownloadUrl } from '@/features/files/api/files-api';
import { isApiError } from '@/lib/api';
import { saveFile } from '@/lib/save-file';
import type { ReviewTaskDetail } from '../types';

function downloadError(error: unknown): string {
  if (isApiError(error)) {
    if (error.status === 410) return '삭제된 사양서예요.';
    if ([401, 403, 404].includes(error.status))
      return '사양서를 받을 수 없어요. 파일과 접근 권한을 확인해주세요.';
  }
  return '사양서를 받지 못했어요. 다시 시도해주세요.';
}

export function ReviewSpecFile({
  file,
}: Readonly<{ file: ReviewTaskDetail['quote']['specFile'] }>) {
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  if (!file) return <p className="text-muted-foreground">첨부 사양서 없음</p>;

  const { fileId, deleted } = file;
  const name =
    file.name?.replaceAll(/[\u202A-\u202E\u2066-\u2069]/g, '') ||
    `사양서.${file.format.toLowerCase()}`;

  async function download() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setDownloading(true);
    setError(null);

    try {
      // 서명 URL은 누를 때마다 새로 받아 바로 사용합니다.
      let signed = await fetchFileDownloadUrl(fileId, signal);
      if (!signal.aborted && Date.parse(signed.expiresAt) <= Date.now())
        signed = await fetchFileDownloadUrl(fileId, signal);
      if (signal.aborted) return;
      // 해석할 수 없는 만료 시각(NaN)도 만료로 본다
      const expiresAt = Date.parse(signed.expiresAt);
      if (Number.isNaN(expiresAt) || expiresAt <= Date.now())
        throw new Error('사양서 다운로드 주소가 만료됐습니다.');

      const response = await fetch(signed.url, { signal, credentials: 'omit' });
      if (!response.ok) throw new Error('사양서를 받지 못했습니다.');
      const blob = await response.blob();
      if (!signal.aborted) saveFile(blob, name);
    } catch (cause) {
      if (!signal.aborted) setError(downloadError(cause));
    } finally {
      request.current = null;
      if (!signal.aborted) setDownloading(false);
    }
  }

  return (
    <div className="grid gap-2">
      <p className="wrap-anywhere">첨부 사양서 · {name}</p>
      {deleted ? (
        <p className="text-danger">삭제된 사양서예요.</p>
      ) : (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="justify-self-start"
          loading={downloading}
          loadingText="사양서 받는 중"
          onClick={() => void download()}
        >
          사양서 다운로드
        </Button>
      )}
      {error && (
        <p className="text-danger" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
