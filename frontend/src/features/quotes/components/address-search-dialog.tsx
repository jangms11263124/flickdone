'use client';

import { useEffect, useRef, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  embedKakaoPostcode,
  loadKakaoPostcode,
  postcodeAddress,
  type KakaoPostcodeTheme,
} from '@/lib/kakao-postcode';
import { RetryAlert } from './retry-alert';

export type PickedAddress = { postalCode: string; address1: string };

/** 검색 화면 색을 지금 화면 토큰(다크 기본)에 맞춘다. 토큰 값을 읽지 못하면 카카오 기본색 */
function postcodeTheme(): KakaoPostcodeTheme {
  const style = getComputedStyle(document.documentElement);
  const token = (name: string) =>
    style.getPropertyValue(`--sf-color-${name}`).trim() || undefined;
  return {
    bgColor: token('surface'),
    searchBgColor: token('surface'),
    contentBgColor: token('surface'),
    pageBgColor: token('surface-soft'),
    textColor: token('text'),
    queryTextColor: token('text'),
    postcodeTextColor: token('accent-text'),
    emphTextColor: token('primary'),
    outlineColor: token('border'),
  };
}

type LoadState = 'loading' | 'ready' | 'failed';

/**
 * 05-3 주소 찾기. 카카오 우편번호 서비스 검색 화면을 대화상자 안에 그리고, 고르면 닫으며 우편번호 · 주소를 넘긴다.
 * 휴대폰에서도 새 창 대신 같은 대화상자를 쓴다 (docs/screens.md 5장 92번)
 */
export function AddressSearchDialog({
  open,
  onOpenChange,
  onPick,
  focusAfterPick,
}: Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (address: PickedAddress) => void;
  /** 고르고 닫힐 때 포커스를 옮길 곳(상세 주소 칸). 그냥 닫으면 연 버튼으로 돌아간다 */
  focusAfterPick?: () => void;
}>) {
  const picked = useRef(false);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <DialogContent
          className="h-full max-h-180"
          // 검색 칸이 iframe 안에 있어 대화상자가 고를 첫 입력이 없다. 카카오가 검색 칸에 포커스를 준다
          onOpenAutoFocus={(event) => {
            picked.current = false;
            event.preventDefault();
          }}
          onCloseAutoFocus={(event) => {
            if (!picked.current || !focusAfterPick) return;
            event.preventDefault();
            focusAfterPick();
          }}
        >
          <DialogHeader>
            <DialogTitle>주소 찾기</DialogTitle>
            <DialogDescription>
              도로명 · 건물 이름 · 지번으로 찾아주세요.
            </DialogDescription>
          </DialogHeader>
          <PostcodeFrame
            onPick={(address) => {
              picked.current = true;
              onPick(address);
              onOpenChange(false);
            }}
          />
        </DialogContent>
      )}
    </Dialog>
  );
}

function PostcodeFrame({
  onPick,
}: Readonly<{ onPick: (address: PickedAddress) => void }>) {
  const frameRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<LoadState>('loading');
  const pickRef = useRef(onPick);
  useEffect(() => {
    pickRef.current = onPick;
  });

  // 다시 불러오기를 누를 때마다 늘려 아래 효과를 다시 돌린다
  const [attempt, setAttempt] = useState(0);
  const retry = () => {
    setState('loading');
    setAttempt((count) => count + 1);
  };

  useEffect(() => {
    let alive = true;
    loadKakaoPostcode().then(
      () => {
        const frame = frameRef.current;
        if (!alive || !frame) return;
        frame.replaceChildren();
        embedKakaoPostcode(frame, {
          theme: postcodeTheme(),
          autoMappingRoad: true,
          oncomplete: (data) =>
            pickRef.current({
              postalCode: data.zonecode,
              address1: postcodeAddress(data),
            }),
        });
        setState('ready');
      },
      () => {
        if (alive) setState('failed');
      },
    );
    return () => {
      alive = false;
    };
  }, [attempt]);

  return (
    <div className="flex min-h-0 flex-1 flex-col px-8 pb-8 max-md:px-6 max-md:pb-6">
      {state === 'loading' && (
        <p role="status" className="py-4 text-body text-muted-foreground">
          주소 찾기를 불러오는 중이에요
        </p>
      )}
      {state === 'failed' && (
        <RetryAlert
          message="주소 찾기를 불러오지 못했어요. 잠시 후 다시 시도해주세요."
          actionLabel="다시 불러오기"
          onRetry={retry}
        />
      )}
      <div
        ref={frameRef}
        hidden={state === 'failed'}
        className="min-h-0 flex-1 overflow-hidden rounded-field border border-border"
      />
    </div>
  );
}
