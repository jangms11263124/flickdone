'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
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

/** 대화상자를 닫은 까닭. 그냥 닫으면(Esc · 닫기) 연 버튼으로 포커스가 돌아간다 */
type CloseReason = 'picked' | 'manual' | null;

/**
 * 05-3 주소 찾기. 카카오 우편번호 서비스 검색 화면을 대화상자 안에 그리고, 고르면 닫으며 우편번호 · 주소를 넘긴다.
 * 휴대폰에서도 새 창 대신 같은 대화상자를 쓴다 (docs/screens.md 5장 92번).
 * 검색 화면 아래에 늘 '직접 입력하기'를 두고, 검색 화면을 불러오지 못하면 그것을 주 버튼으로 둔다.
 * 누르면 닫으며 onManual로 우편번호 · 주소를 직접 입력하게 한다 (docs/ui-rules.md 3.7)
 */
export function AddressSearchDialog({
  open,
  onOpenChange,
  onPick,
  onManual,
  focusAfterPick,
  focusAfterManual,
}: Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (address: PickedAddress) => void;
  /** '직접 입력하기'. 우편번호 · 주소 칸을 입력할 수 있게 바꾼다 */
  onManual: () => void;
  /** 고르고 닫힐 때 포커스를 옮길 곳(상세 주소 칸) */
  focusAfterPick?: () => void;
  /** 직접 입력하기로 닫힐 때 포커스를 옮길 곳(우편번호 칸) */
  focusAfterManual?: () => void;
}>) {
  const closedBy = useRef<CloseReason>(null);
  const close = (reason: CloseReason) => {
    closedBy.current = reason;
    onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <DialogContent
          // 불러오지 못하면 검색 화면 자리가 비어 안내 높이만큼 줄인다
          className="h-full max-h-180 has-[[data-postcode-failed]]:h-auto"
          // 검색 칸이 iframe 안에 있어 대화상자가 고를 첫 입력이 없다. 카카오가 검색 칸에 포커스를 준다
          onOpenAutoFocus={(event) => {
            closedBy.current = null;
            event.preventDefault();
          }}
          onCloseAutoFocus={(event) => {
            let focusAfter: (() => void) | undefined;
            if (closedBy.current === 'picked') focusAfter = focusAfterPick;
            else if (closedBy.current === 'manual')
              focusAfter = focusAfterManual;
            if (!focusAfter) return;
            event.preventDefault();
            focusAfter();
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
              onPick(address);
              close('picked');
            }}
            onManual={() => {
              onManual();
              close('manual');
            }}
          />
        </DialogContent>
      )}
    </Dialog>
  );
}

function PostcodeFrame({
  onPick,
  onManual,
}: Readonly<{
  onPick: (address: PickedAddress) => void;
  onManual: () => void;
}>) {
  const frameRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<LoadState>('loading');
  const pickRef = useRef(onPick);
  useEffect(() => {
    pickRef.current = onPick;
  });

  // 다시 불러오기를 누를 때마다 늘려 아래 효과를 다시 돌린다
  const [attempt, setAttempt] = useState(0);
  // 다시 불러오기를 누르면 그 버튼이 사라지므로 포커스를 다음에 보일 곳으로 옮긴다 (docs/ui-rules.md 10.2):
  // 불러오는 동안 · 불러온 뒤는 '직접 입력하기' 링크, 또 못 불러오면 다시 나타난 '다시 불러오기'
  const manualLinkRef = useRef<HTMLButtonElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const refocusAfterRetry = useRef(false);
  const retry = (event: React.MouseEvent<HTMLButtonElement>) => {
    refocusAfterRetry.current =
      event.currentTarget.ownerDocument.activeElement === event.currentTarget;
    setState('loading');
    setAttempt((count) => count + 1);
  };
  useEffect(() => {
    if (!refocusAfterRetry.current) return;
    if (state === 'failed') retryRef.current?.focus();
    else manualLinkRef.current?.focus();
    if (state !== 'loading') refocusAfterRetry.current = false;
  }, [state]);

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

  const failed = state === 'failed';
  return (
    <div
      data-postcode-failed={failed || undefined}
      className="flex min-h-0 flex-1 flex-col px-8 pb-8 max-md:px-6 max-md:pb-6"
    >
      {state === 'loading' && (
        <output className="block py-4 text-body text-muted-foreground">
          주소 찾기를 불러오는 중이에요
        </output>
      )}
      {failed && (
        // 광고 차단 · 회사망으로 카카오가 막히면 다시 불러와도 같다. 할 일(직접 입력)을 주 버튼으로 둔다
        <div role="alert" className="grid gap-4">
          <p className="text-body text-foreground">
            주소 찾기를 불러오지 못했어요.
            <br />
            주소를 직접 입력해주세요.
          </p>
          <div className="grid grid-cols-2 gap-2 md:flex md:justify-end">
            <Button ref={retryRef} onClick={retry}>
              다시 불러오기
            </Button>
            <Button variant="primary" onClick={onManual}>
              직접 입력하기
            </Button>
          </div>
        </div>
      )}
      <div
        ref={frameRef}
        hidden={failed}
        className="min-h-0 flex-1 overflow-hidden rounded-field border border-border"
      />
      {!failed && (
        // 검색 결과가 없어도 iframe 안이라 알 수 없다. 불러오는 중 · 결과 없음에도 빠져나갈 길을 늘 둔다
        <p className="pt-3 text-label text-muted-foreground">
          찾는 주소가 없으면{' '}
          <button
            ref={manualLinkRef}
            type="button"
            onClick={onManual}
            className="relative font-semibold text-foreground underline underline-offset-4 after:absolute after:-inset-x-2 after:-inset-y-3.5"
          >
            직접 입력하기
          </button>
        </p>
      )}
    </div>
  );
}
