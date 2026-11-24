'use client';

import { useSyncExternalStore } from 'react';
import { Printer } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { Button } from '@/components/ui/button';
import styles from './exhibit-qr-card.module.css';

const subscribeNever = () => () => {};
const browserOrigin = () => globalThis.location.origin;
const serverOrigin = () => '';

/** 공개 작품 주소만 담는다. 검색 조건·해시·파일의 서명 URL은 QR에 포함하지 않는다. */
export function ExhibitQrCard({
  number,
  title,
  artist,
}: Readonly<{ number: number; title: string; artist: string | null }>) {
  const origin = useSyncExternalStore(
    subscribeNever,
    browserOrigin,
    serverOrigin,
  );
  const url = origin ? new URL(`/tactilemuseum/${number}`, origin).href : '';

  return (
    <section
      aria-labelledby="artwork-qr-heading"
      className="grid gap-4 border-t border-border pt-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 id="artwork-qr-heading" className="text-title font-semibold">
          작품 QR 코드
        </h3>
        <Button
          variant="secondary"
          disabled={!url}
          onClick={() => globalThis.print()}
        >
          <Printer aria-hidden="true" className="size-4" />
          출력하기
        </Button>
      </div>
      <div
        data-artwork-qr
        className={`${styles.card} grid items-center gap-5 rounded-field border border-border p-4 sm:grid-cols-[auto_1fr]`}
      >
        {url ? (
          <QRCodeSVG
            value={url}
            size={192}
            level="M"
            marginSize={4}
            bgColor="#FFFFFF"
            fgColor="#000000"
            role="img"
            aria-label={`${number}번 ${title} 작품 페이지 QR 코드`}
            className="max-w-full justify-self-center"
          />
        ) : (
          <p // NOSONAR: 시각장애 관람객용 VoiceOver(iOS Safari)에서 <output>이 role=status와 다르게 읽힐 수 있어 검증된 role=status 유지
            role="status"
            className="text-label text-muted-foreground"
          >
            QR 코드를 준비하고 있어요.
          </p>
        )}
        <div className="grid min-w-0 gap-2">
          <p className="text-label text-muted-foreground">{number}번 작품</p>
          <p className="text-title font-semibold">{title}</p>
          <p className="text-label text-muted-foreground">
            {artist ?? '작자 미상'}
          </p>
          <p className="text-label">
            QR 코드를 스캔하면 이 작품을 감상할 수 있어요.
          </p>
          {url && (
            <a
              href={url}
              className="break-all rounded-field text-caption text-primary underline underline-offset-4"
            >
              {url}
            </a>
          )}
        </div>
      </div>
    </section>
  );
}
