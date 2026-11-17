'use client';

import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import { startDownload } from '@/lib/save-file';
import { cn } from '@/lib/utils';
import { fetchFileDownloadUrl } from '../api/files-api';
import { modelFileDownloadFailure } from '../utils/model-file-download';

/**
 * 둥근 받침 안으로 내려오는 화살표 (5차 QA 24번 사용자 지정 모양). lucide의 Download는 받침 모서리가 각지고
 * 화살표가 받침 위에서 멈춰 따로 그린다. 선 굵기 · 끝 모양은 lucide 아이콘(연필)과 같게 맞춘다
 */
function TrayDownloadIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 13v2a5 5 0 0 0 5 5h6a5 5 0 0 0 5-5v-2" />
      <path d="M12 4v11" />
      <path d="m7.5 10.5 4.5 4.5 4.5-4.5" />
    </svg>
  );
}

/**
 * 파일 이름 옆 받기 아이콘 (5차 QA 24번). 고객이 올렸거나 말로 만들어 견적에 넣은 3D 모델 원본을 그 이름 그대로 내려받는다.
 * 이름 바꾸기 연필(RenameButton inline)과 같은 작은 아이콘 버튼이고, 글자 없이 화면 읽기에는 '○○ 모델 파일 받기'로 읽힌다(docs/ui-rules.md 10.4).
 * 고객은 자기 파일만, 운영자 · 관리자는 모든 파일을 받는다(서버 file-actor). 서명 URL은 누를 때마다 새로 받아 바로 쓰고,
 * 받자마자 이미 만료로 보이면(시계 차이 등) 한 번 더 받는다. 받는 동안은 아이콘 대신 도는 표시를 보이고,
 * 실패하면 아이콘 아래에 빨간 문구를 띄운다(품목 줄 배치를 밀어내지 않게 겹쳐 띄운다)
 */
export function ModelFileDownload({
  fileId,
  name,
  alertAlign = 'end',
  className,
}: Readonly<{
  fileId: string;
  /** 받을 파일 이름(확장자 포함). 화면 읽기 이름 '○○ 모델 파일 받기'에 쓴다 */
  name: string;
  /** 실패 문구를 아이콘의 어느 쪽 끝에 맞춰 띄울지. 줄 오른쪽 끝에 있으면 end, 이름 바로 뒤면 start */
  alertAlign?: 'start' | 'end';
  className?: string;
}>) {
  const [downloading, setDownloading] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // 아이콘이 꺼지기 전에 두 번 눌러도 한 번만 받는다
  const running = useRef(false);
  const label = `${name} 모델 파일 받기`;

  async function download() {
    if (running.current) return;
    running.current = true;
    setDownloading(true);
    setFailure(null);
    try {
      let signed = await fetchFileDownloadUrl(fileId);
      if (Date.parse(signed.expiresAt) <= Date.now()) {
        signed = await fetchFileDownloadUrl(fileId);
      }
      startDownload(signed.url);
    } catch (cause) {
      setFailure(modelFileDownloadFailure(cause));
    } finally {
      running.current = false;
      setDownloading(false);
    }
  }

  return (
    <span className={cn('relative inline-flex shrink-0', className)}>
      <Button
        variant="quiet"
        size="icon-sm"
        aria-label={label}
        title="모델 파일 받기"
        loading={downloading}
        className="text-muted-foreground"
        onClick={() => void download()}
      >
        <TrayDownloadIcon />
      </Button>
      {failure && (
        <p
          role="alert"
          className={cn(
            'absolute top-full z-10 mt-1 w-max max-w-64 rounded-field border border-border bg-card px-3 py-2 text-label text-danger shadow-md',
            alertAlign === 'end' ? 'right-0' : 'left-0',
          )}
        >
          <Sentences text={failure} />
        </p>
      )}
    </span>
  );
}
