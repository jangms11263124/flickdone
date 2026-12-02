'use client';

import Image from 'next/image';
import { useState } from 'react';

/** 서명 URL은 최적화 서버에 전달하거나 캐시하지 않고 브라우저에서 직접 읽는다. */
export function ExhibitImage({
  url,
  title,
  onError,
}: Readonly<{
  url: string | null;
  title: string;
  onError?: () => void;
}>) {
  const [failed, setFailed] = useState(false);
  return (
    <div className="relative grid aspect-[4/3] place-items-center overflow-hidden rounded-stage bg-stage">
      {url && !failed ? (
        <Image
          unoptimized
          fill
          sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 40vw"
          className="object-contain"
          src={url}
          alt={`${title} 원화`}
          onError={() => {
            setFailed(true);
            onError?.();
          }}
        />
      ) : (
        <p className="px-6 text-center text-label text-muted-foreground">
          {failed
            ? '원화를 불러오지 못했어요.'
            : '원화 이미지를 준비 중이에요.'}
        </p>
      )}
    </div>
  );
}
