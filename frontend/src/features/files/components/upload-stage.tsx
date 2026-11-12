'use client';

import { Button } from '@/components/ui/button';
import type { LengthUnit } from '../utils/model-file';
import type { UploadItem } from '../utils/upload-items';
import { LocalModelPreview } from './local-model-preview';

/**
 * 미리보기 칸에 그린 올린 파일 (S15P31D110-344). 올리는 동안에도 고른 원본을 3D로 보이고,
 * 올리지 못한 파일이면 아래에 까닭과 '다시 시도'(실패만)를 둔다. 빼기는 칩의 ✕로 한다
 */
export function UploadStage({
  item,
  file,
  unit,
  onRetry,
}: Readonly<{
  item: UploadItem;
  file: File | undefined;
  unit: LengthUnit | undefined;
  onRetry: (key: string) => void;
}>) {
  const problem = item.status === 'rejected' || item.status === 'failed';
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <LocalModelPreview
        key={item.key}
        fileKey={item.key}
        name={item.name}
        file={file}
        unit={unit}
      />
      {problem && item.message && (
        // 3D가 칸 끝까지 차므로 오류 줄은 칸 가장자리에서 띄운다
        <div className="mx-3 mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-card bg-danger-bg px-4 py-2">
          <p
            role="alert"
            className="min-w-0 grow basis-40 text-label text-danger"
          >
            {/* 칩이 여럿이면 어느 파일인지 문구 앞에 이름을 둔다 (S15P31D110-344) */}
            <span className="font-semibold break-all">{item.name}</span>
            <span aria-hidden="true"> · </span>
            {item.message}
          </p>
          {item.status === 'failed' && (
            <Button variant="soft" size="sm" onClick={() => onRetry(item.key)}>
              다시 시도
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
