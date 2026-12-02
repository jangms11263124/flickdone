'use client';

import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type MouseEvent,
} from 'react';
import Link from 'next/link';
import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { isApiError } from '@/lib/api';
import { formatKstDate, formatMoney } from '@/lib/format';
import { discardQuote } from '../api/quotes-api';
import type { QuoteListItem } from '../utils/quote-list';
import { quoteSheetPath } from '../utils/quote-route';

/** 버리지 못했고 다시 누르면 될 수 있는 실패(연결 끊김 · 서버 오류) */
export const DISCARD_FAILED_MESSAGE =
  '삭제하지 못했어요. 잠시 후 다시 시도해주세요.';

/**
 * 버릴 수 있는 견적(작성 중 · 주문 가능 · 만료 · 견적 불가)의 휴지통 버튼 (08 견적 탭 · 02 최근 견적 이어 하기, docs/ui-rules.md 2.17).
 * 아이콘만 두고 평소엔 흐린 글자색, 가리키면 옅은 바탕이 생긴다. 누르면 확인 창을 연다(빨강은 그 창의 확인 버튼에만).
 * 08 줄 · 카드는 다른 버튼과 같은 높이(icon 44px), 02 카드는 금액 · 글 옆이라 작게(icon-sm, 누르는 영역은 44px)
 */
export function DiscardQuoteButton({
  quoteNo,
  size = 'icon',
  onClick,
}: Readonly<{
  quoteNo: string;
  size?: 'icon' | 'icon-sm';
  /** 누른 버튼을 넘긴다. 확인 창을 닫은 뒤 포커스를 돌려줄 곳이다 */
  onClick: (opener: HTMLButtonElement) => void;
}>) {
  return (
    <Button
      variant="quiet"
      size={size}
      aria-label={`${quoteNo} 삭제`}
      onClick={(event: MouseEvent<HTMLButtonElement>) =>
        onClick(event.currentTarget)
      }
    >
      <Trash2
        aria-hidden="true"
        className={size === 'icon' ? 'size-5' : 'size-4'}
      />
    </Button>
  );
}

/**
 * 견적을 버릴 때 한 번 묻는다 (DELETE /quotes/{quoteNo}, 작성 중 · 주문 가능 · 만료 · 견적 불가, docs/ui-rules.md 2.12 · 2.17).
 * 확인 창(size confirm)이라 버튼은 테두리 없는 글자 버튼이고, 버린 견적은 되돌릴 수 없어 '삭제하기'만 빨간 글자다(docs/ui-rules.md 2.11).
 * 묻는 말 아래 설명 문장은 두지 않고 어느 견적인지(파일 수 · 금액이 있으면 금액 · 만든 날)만 보인다(S15P31D110-380). 열면 앞의 '취소'에 포커스가 간다. 버리는 동안에는 닫지 않는다.
 * - 버렸거나 이미 없는 견적(404): onDiscarded가 목록을 다시 불러온 뒤 창을 닫는다
 * - 그사이 검토 중이 됐거나 주문한 견적(409 QUOTE_NOT_EDITABLE): 다시 눌러도 같아 목록을 맞춘 뒤 창 안 빨간 상자로 알리고 '삭제하기'를 잠근다
 * - 그 밖의 실패: 창 안 빨간 문구 한 줄, '삭제하기'로 다시 누른다
 */
export function DiscardQuoteDialog({
  quote,
  onOpenChange,
  onDiscarded,
  onStale,
  onCloseAutoFocus,
}: Readonly<{
  /** 버릴 견적. null이면 닫혀 있다 */
  quote: QuoteListItem | null;
  onOpenChange: (open: boolean) => void;
  /** 버렸다(이미 없는 견적 포함). 목록을 맞추고 창을 닫는다 */
  onDiscarded: (quoteNo: string) => Promise<void>;
  /** 이 견적은 버릴 수 없게 바뀌었다(409). 목록을 맞춘다 */
  onStale: () => Promise<void>;
  /** 닫힌 뒤 포커스를 옮길 곳 (버린 줄은 없어져 연 버튼으로 돌아갈 수 없다) */
  onCloseAutoFocus?: ComponentProps<typeof DialogContent>['onCloseAutoFocus'];
}>) {
  // 닫히는 동안(사라지는 움직임)에도 견적 정보를 그대로 두어 창 높이가 튀지 않게 한다
  const [shown, setShown] = useState(quote);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);
  // 같은 틱에 두 번 눌려도 요청은 하나만 (버튼이 잠기기 전)
  const sending = useRef(false);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  // 열 때마다(같은 견적을 다시 열어도) 처음 상태로 연다. 앞의 실패 문구를 남기지 않는다
  const [wasOpen, setWasOpen] = useState(false);
  if ((quote !== null) !== wasOpen) {
    setWasOpen(quote !== null);
    if (quote !== null) {
      setShown(quote);
      setPending(false);
      setError(null);
      setBlocked(false);
    }
  }

  // 잠긴 '삭제하기'에서 잃은 포커스는 닫기로 보낸다. 그사이 고객이 옮긴 포커스는 빼앗지 않는다
  useEffect(() => {
    if (!blocked) return;
    const active = document.activeElement;
    const lost =
      !active ||
      active === document.body ||
      active.getAttribute('role') === 'dialog';
    if (lost) closeButtonRef.current?.focus();
  }, [blocked]);

  const confirm = async () => {
    if (!shown || sending.current || blocked) return;
    sending.current = true;
    setPending(true);
    setError(null);
    try {
      try {
        await discardQuote(shown.quoteNo);
      } catch (error_) {
        // 이미 없는 견적(다른 탭에서 버림)은 바라던 결과와 같아 버린 것으로 본다
        if (!isApiError(error_, 'NOT_FOUND')) throw error_;
      }
      await onDiscarded(shown.quoteNo);
    } catch (error_) {
      if (isApiError(error_, 'QUOTE_NOT_EDITABLE')) {
        await onStale();
        setBlocked(true);
      } else {
        setError(DISCARD_FAILED_MESSAGE);
      }
    } finally {
      sending.current = false;
      setPending(false);
    }
  };

  return (
    <Dialog
      open={quote !== null}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
    >
      <DialogContent size="confirm" onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader showCloseButton={false}>
          <DialogTitle>견적을 삭제할까요?</DialogTitle>
        </DialogHeader>
        <DialogBody className="grid gap-3">
          {/* 어느 견적인지가 창의 설명이다 */}
          {shown && (
            <DialogDescription asChild>
              <p className="flex flex-wrap items-center gap-x-2 rounded-card bg-secondary px-3 py-2 text-label text-foreground tabular-nums">
                <span className="font-mono font-bold">{shown.quoteNo}</span>
                <span className="text-muted-foreground">
                  {[
                    shown.itemsCount > 0 && `파일 ${shown.itemsCount}개`,
                    shown.totalWithVat !== null &&
                      formatMoney(shown.totalWithVat, shown.currency),
                    formatKstDate(shown.createdAt),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </p>
            </DialogDescription>
          )}
          {blocked && shown && <BlockedNotice quoteNo={shown.quoteNo} />}
          {error && (
            // 두 문장이어도 한 줄로 이어 쓴다 (02 파일 빼기 확인 창과 같다, docs/screens.md 5장 57번)
            <p role="alert" className="text-label text-pretty text-danger">
              {error}
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          <DialogClose asChild>
            <Button ref={closeButtonRef} variant="quiet" disabled={pending}>
              {blocked ? '닫기' : '취소'}
            </Button>
          </DialogClose>
          <Button
            variant="quiet-danger"
            loading={pending}
            loadingText="삭제하는 중"
            disabled={blocked}
            onClick={confirm}
          >
            삭제하기
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * 그사이 검토 중이 됐거나 주문해 버릴 수 없음(409). 다시 눌러도 같은 결과라 알리기만 하는 빨간 상자에 두고
 * 볼 곳을 글자 링크로 잇는다. 어느 쪽인지 몰라도 견적서(05 · 06)가 검토 안내나 '이미 주문한 견적이에요'로 지금 상태를 보인다
 * (탈퇴 확인 창의 막힌 이유와 같은 모양, docs/ui-rules.md 2.12)
 */
function BlockedNotice({ quoteNo }: Readonly<{ quoteNo: string }>) {
  return (
    <div
      role="alert"
      className="grid gap-1 rounded-field bg-danger-bg p-3 text-label text-danger"
    >
      <p className="font-semibold">견적 상태가 바뀌었어요</p>
      <p>검토 중이거나 주문한 견적은 삭제할 수 없어요.</p>
      <Link
        href={quoteSheetPath(quoteNo)}
        className="inline-flex min-h-11 items-center justify-self-start font-semibold underline underline-offset-4"
      >
        견적서 보기
      </Link>
    </div>
  );
}

/** 확인 창을 연 견적. 닫힌 뒤 포커스를 옮길 때 쓴다 */
export type DiscardTarget = {
  quote: QuoteListItem;
  /** 목록에서의 자리. 버린 뒤에는 그 자리에 온 견적(없으면 앞 견적)으로 포커스를 옮긴다 */
  index: number;
  /** 연 버튼. 남아 있으면(취소) 그리로 돌아간다 */
  opener: HTMLElement | null;
};

/**
 * 확인 창이 닫힌 뒤 포커스를 옮긴다 (docs/ui-rules.md 10.2). 연 버튼이 남아 있으면(취소) 그리로,
 * 상태가 바뀌어(409) 버튼만 없어졌으면 그 견적번호로, 버려서 줄이 없어졌으면 그 자리에 온 견적번호(없으면 앞 견적)로 옮긴다.
 * 견적번호 링크는 `data-quote-link`로 찾는다. 같은 링크가 여럿(표 · 휴대폰 카드)이면 보이는 쪽만 포커스를 받는다.
 * 옮길 견적이 없으면 false (부른 곳이 안내의 버튼 등으로 옮긴다)
 */
export function focusAfterDiscard(
  closed: DiscardTarget,
  list: Element | null,
  items: readonly QuoteListItem[],
) {
  if (closed.opener?.isConnected) {
    closed.opener.focus();
    return true;
  }
  if (!list) return false;
  const candidates = [
    closed.quote.quoteNo,
    items[closed.index]?.quoteNo,
    items[closed.index - 1]?.quoteNo,
  ];
  const links = [...list.querySelectorAll<HTMLElement>('[data-quote-link]')];
  for (const quoteNo of candidates) {
    for (const link of links) {
      if (link.dataset.quoteLink !== quoteNo) continue;
      link.focus();
      if (link.ownerDocument.activeElement === link) return true;
    }
  }
  return false;
}
