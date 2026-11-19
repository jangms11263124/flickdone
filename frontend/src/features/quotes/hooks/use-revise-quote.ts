'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { loginHref } from '@/features/auth/utils/login-redirect';
import { createIdempotencyKey } from '@/lib/api';
import { reviseQuote, type RevisedQuote } from '../api/quotes-api';
import type { QuoteSheet } from '../api/quote-sheet-api';
import { revisionBody, type ConditionDraft } from '../utils/condition-change';
import {
  dropsIdempotencyKey,
  reviseFailure,
} from '../utils/revise-error-message';
import type { ConditionLock } from './use-condition-estimate';
import type { ReviewReason } from '../utils/review-reasons';

type ReviseOptions = {
  quote: QuoteSheet;
  draft: ConditionDraft;
  /** 바꿔 본 희망 수령일. 견적서 값과 다를 때만 함께 보낸다 */
  dueDate: string | null;
  /** 미리보기가 지금 조건을 운영자 확인 대상이라고 알렸으면 그 사유. 보내기 전에 확인 창을 띄운다 */
  reviewReasons: readonly ReviewReason[] | null;
  /** 다음 차수 견적을 받았다 (QUOTED 또는 IN_REVIEW) */
  onRevised: (quote: RevisedQuote) => void;
  /** 조건 오류가 난 품목. 그 품목 탭을 연다 */
  onFailedItem: (itemNo: number) => void;
};

/**
 * 05-2 '다음 차수 견적 받기' (POST /quotes/{quoteNo}/revisions). 바꾼 조건을 품목 전체 목록으로 보내 새 차수 견적을 만든다.
 * 운영자 확인으로 넘어가는 변경이면 확인 창에서 한 번 더 묻고 acceptReview: true로 보낸다. 미리보기로 몰랐어도
 * 서버가 409 REVIEW_CONFIRMATION_REQUIRED를 주면 같은 확인 창으로 잇는다(저장되지 않아 같은 키로 다시 보낸다).
 * 같은 조건이면 같은 Idempotency-Key로 보내 두 번 눌러도 차수가 하나만 생긴다 (docs/api.md 0장 멱등성)
 */
export function useReviseQuote({
  quote,
  draft,
  dueDate,
  reviewReasons,
  onRevised,
  onFailedItem,
}: ReviseOptions) {
  const router = useRouter();
  const [sending, setSending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // 확인 창에 보일 사유: 미리보기 판정 또는 409 details
  const [confirmReasons, setConfirmReasons] = useState<
    readonly ReviewReason[] | null
  >(null);
  const [locked, setLocked] = useState<ConditionLock | null>(null);
  // 다시 보내도 같은 결과인 실패(품목 파일을 읽을 수 없음). 조건을 바꿔도 풀리지 않는다
  const [stuck, setStuck] = useState<string | null>(null);
  // 실패 문구는 그 조건에만 둔다. 조건을 고치면 지운다
  const [failure, setFailure] = useState<{
    signature: string;
    message: string;
  } | null>(null);
  // 같은 틱에 두 번 눌려도 요청은 하나만 (버튼이 잠기기 전). 받은 뒤에는 닫히는 동안에도 다시 보내지 않는다
  const busy = useRef(false);
  // 보낸 조건과 그 키, 그 조건에 받은 운영자 확인 동의. 조건이 바뀌면 새 키 · 동의도 새로 받는다.
  // 같은 키는 같은 본문으로만 다시 보낼 수 있어(다르면 409 IDEMPOTENCY_KEY_REUSED) 동의를 키와 함께 둔다
  const attempt = useRef<{
    signature: string;
    key: string;
    acceptReview: boolean;
  } | null>(null);

  const body = revisionBody(quote, draft, dueDate);
  const signature = body ? JSON.stringify(body) : null;

  const nameOf = (itemNo: number) =>
    quote.items.find((item) => item.itemNo === itemNo)?.file.name ?? undefined;

  const send = async (acceptReview: boolean) => {
    if (!body || !signature || busy.current) return;
    busy.current = true;
    setSending(true);
    setFailure(null);
    const previous =
      attempt.current?.signature === signature ? attempt.current : null;
    // 같은 조건에 이미 동의했으면(응답을 못 받은 재시도 등) 그 동의를 그대로 실어 처음 요청과 같은 본문으로 보낸다
    const current = {
      signature,
      key: previous?.key ?? createIdempotencyKey(),
      acceptReview: acceptReview || (previous?.acceptReview ?? false),
    };
    attempt.current = current;
    try {
      const revised = await reviseQuote(
        quote.quoteNo,
        current.acceptReview ? { ...body, acceptReview: true } : body,
        current.key,
      );
      onRevised(revised);
      return;
    } catch (error) {
      if (dropsIdempotencyKey(error)) attempt.current = null;
      const result = reviseFailure(error, nameOf);
      switch (result.kind) {
        case 'confirm':
          setConfirmReasons(result.reasons);
          setConfirming(true);
          break;
        case 'login':
          // 비회원은 운영자 확인을 받을 수 없다. 로그인하면 이 견적을 계정으로 가져와 견적서로 돌아온다.
          // 옮기는 동안 대화상자가 '받는 중'으로 잠긴 채 남지 않게 아래에서 풀어 둔다
          router.push(
            loginHref(`/quotes/${encodeURIComponent(quote.quoteNo)}`, 'review'),
          );
          break;
        case 'locked':
          setLocked(result.lock);
          break;
        case 'message':
          if (!result.canRetry) setStuck(result.message);
          else setFailure({ signature, message: result.message });
          if (result.itemNo !== null) onFailedItem(result.itemNo);
          break;
      }
    }
    busy.current = false;
    setSending(false);
  };

  return {
    /** 조건이 비어 보낼 수 없는 품목이 있다 (재질 · 수량) */
    incomplete: body === null,
    sending,
    locked,
    /** 지금 조건으로 보낸 뒤 받은 실패 문구 */
    failure:
      stuck ??
      (failure && failure.signature === signature ? failure.message : null),
    /** 다시 보내도 같은 결과라 주 버튼을 잠근다 */
    stuck: stuck !== null,
    /** 주 버튼: 운영자 확인 대상이면 확인 창부터, 아니면 바로 보낸다 */
    request: () => {
      if (reviewReasons) {
        setConfirmReasons(reviewReasons);
        setConfirming(true);
      } else void send(false);
    },
    confirmOpen: confirming,
    confirmReasons,
    setConfirmOpen: setConfirming,
    confirm: () => {
      // 닫히는 동안 한 번 더 눌러도 두 번 보내지 않는다
      if (!confirming) return;
      setConfirming(false);
      void send(true);
    },
  };
}
