'use client';

import { useState } from 'react';
import {
  CHECK_FAILED,
  type ReviewPreview,
  type ReviewPreviewState,
} from './use-estimate-preview';

/**
 * 02 "견적 받기": 이대로 받으면 운영자 확인으로 가는 견적이면 확인 창을 먼저 띄우고, 아니면 바로 받는다.
 * 서버(finalize)에는 확인 장치가 없고 검토 중에는 고치거나 철회할 수 없어서 화면에서 확인받는다(docs/screens.md 5장 18번).
 * 판정이 아직이면(바꾼 직후 · 요청 중 · 앞서 실패) 판정을 받아 온 뒤 정한다.
 * 판정을 못 받으면(오류 · 10초) 잠금을 풀고 알리기만 하고, 그 값으로 한 번 더 누르면 판정 없이 받는다(서버가 다시 판정).
 * 미리보기가 계속 안 돼도 견적 받기가 막히지 않고, 모르는 사이 검토로 넘어가지도 않게 하려는 것이다
 */
export function useFinalizeGate(
  review: ReviewPreviewState,
  finalize: () => void,
) {
  // 견적 받기를 눌렀는데 판정을 기다리는 중
  const [checking, setChecking] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const decide = (preview: ReviewPreview | null) => {
    if (preview) setConfirming(true);
    else finalize();
  };

  const request = () => {
    if (review.known) {
      decide(review.preview);
      return;
    }
    if (review.checkFailed) {
      finalize();
      return;
    }
    setChecking(true);
    void review.check().then((result) => {
      setChecking(false);
      if (result !== CHECK_FAILED) decide(result);
    });
  };

  const confirm = () => {
    // 닫히는 동안 한 번 더 눌러도 두 번 받지 않는다
    if (!confirming) return;
    setConfirming(false);
    finalize();
  };

  return {
    checking,
    request,
    confirmOpen: confirming,
    setConfirmOpen: setConfirming,
    confirm,
  };
}
