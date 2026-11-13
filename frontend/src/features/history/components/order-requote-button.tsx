'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  applyRequoteDueDate,
  RequoteDueField,
} from '@/features/orders/components/requote-due-field';
import { requoteErrorMessage } from '@/features/orders/utils/requote-error';
import { quoteEditPath } from '@/features/quotes/utils/quote-route';
import { isApiError } from '@/lib/api';
import { requoteWholeOrder } from '../api/order-requote-api';
import { orderDetailPath } from '../utils/history-url';

// 쓸 수 없는 파일(410 · 422). 목록에는 품목이 없어 그 품목을 빼는 것은 품목을 고를 수 있는 주문 상세에서 한다
function isUnusableFile(error: unknown) {
  return isApiError(error) && (error.status === 410 || error.status === 422);
}

const focusOnMount = (node: HTMLAnchorElement | null) => node?.focus();

// 쓸 수 없는 파일이면 아래 주 버튼이 주문 상세로 바뀌어 문구에는 링크를 두지 않는다
function requoteError(error: unknown): ReactNode {
  return requoteErrorMessage(error, {
    notFound: '목록을 새로 불러와주세요.',
    unusableFile: () =>
      '사용할 수 없는 파일이 있어요. 주문 상세에서 그 품목을 빼고 받아주세요.',
  });
}

/**
 * 끝난 주문(출고 · 취소 · 반려)의 '다시 견적 받기'. 확인 창에서 주문의 모든 파일로 작성 중 견적을 만들고 그 제작 조건(02)으로 간다.
 * 견적이 서버에 생기고 하루 견적 한도를 쓰므로 바로 만들지 않고 한 번 묻는다. 품목을 고르려면 07 주문 상세에서 한다.
 * 쓸 수 없는 파일로 실패하면 같은 실패를 되풀이하지 않게 주 버튼을 '주문 상세에서 고르기'로 바꾼다 (S15P31D110-351)
 */
export function OrderRequoteButton({
  orderNo,
  className,
}: Readonly<{ orderNo: string; className?: string }>) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ReactNode>(null);
  const [unusable, setUnusable] = useState(false);
  const [dueDate, setDueDate] = useState<string | null>(null);
  // 다시 보내면 견적이 한 장 더 생겨 화면 이동이 끝날 때까지 잠근다
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  function changeOpen(next: boolean) {
    if (request.current) return;
    if (next) {
      setError(null);
      setUnusable(false);
      setDueDate(null);
    }
    setOpen(next);
  }

  async function submit() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError(null);
    try {
      const { quoteNo } = await requoteWholeOrder(orderNo, controller.signal);
      if (controller.signal.aborted) return;
      // 고른 희망 수령일을 새 견적에 넣는다 (QA 106)
      await applyRequoteDueDate(quoteNo, dueDate);
      if (!controller.signal.aborted) router.push(quoteEditPath(quoteNo));
    } catch (failure) {
      if (controller.signal.aborted) return;
      setError(requoteError(failure));
      setUnusable(isUnusableFile(failure));
      request.current = null;
      setPending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        {/* 줄 전체가 링크라 글자처럼 보이면 누를 수 있는지 모른다. 견적 탭의 이어 하기와 같은 테두리 버튼 */}
        <Button
          variant="secondary"
          aria-label={`${orderNo} 다시 견적 받기`}
          className={className}
        >
          다시 견적 받기
        </Button>
      </DialogTrigger>
      {/* 확인 창 공통 크기 · 여백과 글자 버튼 (docs/ui-rules.md 2.11, S15P31D110-380) */}
      <DialogContent size="confirm">
        <DialogHeader showCloseButton={false}>
          <DialogTitle>다시 견적 받을까요?</DialogTitle>
          <DialogDescription className="grid break-keep">
            <span>
              <span className="font-mono tabular-nums">{orderNo}</span>의 파일
              그대로 새 견적을 만들어요.
            </span>
            <span>금액은 지금 기준으로 다시 계산해요.</span>
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="grid gap-3">
          <RequoteDueField
            value={dueDate}
            onChange={setDueDate}
            disabled={pending || unusable}
          />
          {error && (
            <p
              role="alert"
              className="text-label break-keep text-danger wrap-anywhere"
            >
              {error}
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="quiet" disabled={pending}>
              닫기
            </Button>
          </DialogClose>
          {unusable ? (
            // 누른 새 견적 만들기가 사라져 포커스를 이 버튼으로 옮긴다(Enter로 바로 주문 상세)
            <Link
              ref={focusOnMount}
              href={orderDetailPath(orderNo)}
              className={buttonVariants({ variant: 'quiet-primary' })}
            >
              주문 상세에서 고르기
            </Link>
          ) : (
            <Button
              variant="quiet-primary"
              loading={pending}
              loadingText="견적 만드는 중"
              onClick={() => void submit()}
            >
              새 견적 만들기
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
