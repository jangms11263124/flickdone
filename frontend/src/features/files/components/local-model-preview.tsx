'use client';

import { useEffect, useState } from 'react';
import { MiddleTruncate } from '@/components/ui/middle-truncate';
import { modelDisplayName } from '../utils/model-file';
import { cn } from '@/lib/utils';
import { ModelViewer } from '@/features/model-viewer/components/model-viewer';
import type { ViewerModel } from '@/features/model-viewer/types';
import type { LengthUnit } from '../utils/model-file';

type LocalModelPreviewProps = {
  /** 화면 안 파일 키 (올리는 파일 목록의 key) */
  fileKey: string;
  name: string;
  /** 고른 원본 파일. 올리기 전에 걸러진 파일이면 없다 */
  file: File | undefined;
  /** 올릴 때 고른 단위. 서버 치수 전이라 파일 크기 × 단위로 바닥 눈금을 깐다 (S15P31D110-370) */
  unit?: LengthUnit;
  className?: string;
};

const MM_PER_INCH = 25.4;

/** 고른 단위의 1단위가 몇 mm인지. 모르면 눈금을 깔지 않게 undefined */
function unitMm(unit: LengthUnit | undefined) {
  if (unit === 'INCH') return MM_PER_INCH;
  if (unit === 'MM') return 1;
  return undefined;
}

/** 파일 이름 확장자로 뷰어 형식을 정한다. 서버가 거르기 전이라 STL · OBJ만 그린다 */
function formatOf(name: string): ViewerModel['format'] | null {
  const ext = name.split('.').pop()?.toLowerCase();
  return ext === 'stl' || ext === 'obj' ? ext : null;
}

/**
 * 고른 파일을 서버에 올리는 동안에도 이 화면에서 바로 3D로 보인다 (S15P31D110-344).
 * 브라우저 안 주소(blob:)로 그리고, 파일이 바뀌거나 칸이 사라지면 주소를 거둔다. 치수는 서버 분석 뒤 제작 조건 화면에서 보인다
 */
export function LocalModelPreview({
  fileKey,
  name,
  file,
  unit,
  className,
}: Readonly<LocalModelPreviewProps>) {
  const [url, setUrl] = useState<{ key: string; href: string } | null>(null);
  const format = formatOf(name);

  useEffect(() => {
    if (!file || !format) return;
    // 주소는 이 실행에서 만들고 정리에서 거둔다(개발 모드에서 두 번 실행돼도 거둔 주소를 쓰지 않게). 상태는 다음 틱에 넣는다
    const href = URL.createObjectURL(file);
    let alive = true;
    void Promise.resolve().then(() => {
      if (alive) setUrl({ key: fileKey, href });
    });
    return () => {
      alive = false;
      URL.revokeObjectURL(href);
    };
  }, [file, fileKey, format]);

  if (!file || !format) {
    // 형식이 아니면 형식을, 올리기 전에 걸러진 파일(크기 · 개수)이면 까닭은 아래 빨간 줄이 알려 미리보기가 없다고만 쓴다
    return (
      <div className="grid h-full min-h-48 place-content-center p-6 text-center">
        <p className="text-label text-muted-foreground">
          {format
            ? '이 파일은 미리 볼 수 없어요.'
            : 'STL · OBJ 파일만 미리 볼 수 있어요.'}
        </p>
      </div>
    );
  }
  return (
    <ModelViewer
      model={{
        key: fileKey,
        url: url?.key === fileKey ? url.href : null,
        format,
        label: modelDisplayName(name),
      }}
      showDimensions={false}
      sourceUnitMm={unitMm(unit)}
      fillDesktop
      // 칩 줄에서 어느 파일을 보는지 미리보기 안에서도 알 수 있게 왼쪽 위에 이름을 둔다 (S15P31D110-344)
      corner={
        <p className="max-w-48 font-filename text-caption text-muted-foreground">
          <MiddleTruncate text={modelDisplayName(name)} ellipsis="end" />
        </p>
      }
      // 빈 칸과 같은 바탕에 칸 끝까지 그린다(안쪽에 다른 색 상자가 보이지 않게, S15P31D110-370)
      className={cn('bg-transparent dark:bg-transparent', className)}
    />
  );
}
