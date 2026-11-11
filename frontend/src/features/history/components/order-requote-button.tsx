'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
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
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  REQUOTE_LINK,
  requoteErrorMessage,
} from '@/features/orders/utils/requote-error';
import { quoteEditPath } from '@/features/quotes/utils/quote-route';
import { requoteWholeOrder } from '../api/order-requote-api';
import { orderDetailPath } from '../utils/history-url';

// 쓸 수 없는 파일이 있으면 그 품목을 빼는 것은 품목을 고를 수 있는 주문 상세에서 한다
function requoteError(error: unknown, orderNo: string): ReactNode {
  return requoteErrorMessage(error, {
    notFound: '목록을 새로 불러와주세요.',
    unusableFile: () => (
      <>
        사용할 수 없는 파일이 있어요.{' '}
        <Link href={orderDetailPath(orderNo)} className={REQUOTE_LINK}>
          주문 상세
        </Link>
        에서 그 품목을 빼고 받아주세요.
      </>
    ),
  });
}

/**
 * 끝난 주문(출고 · 취소 · 반려)의 '다시 견적 받기'. 확인 창에서 주문의 모든 파일로 작성 중 견적을 만들고 그 제작 조건(02)으로 간다.
 * 견적이 서버에 생기고 하루 견적 한도를 쓰므로 바로 만들지 않고 한 번 묻는다. 품목을 고르려면 07 주문 상세에서 한다
 */
export function OrderRequoteButton({
  orderNo,
  className,
}: Readonly<{ orderNo: string; className?: string }>) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ReactNode>(null);
  // 다시 보내면 견적이 한 장 더 생겨 화면 이동이 끝날 때까지 잠근다
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  function changeOpen(next: boolean) {
    if (request.current) return;
    if (next) setError(null);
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
      if (!controller.signal.aborted) router.push(quoteEditPath(quoteNo));
    } catch (failure) {
      if (controller.signal.aborted) return;
      setError(requoteError(failure, orderNo));
      request.current = null;
      setPending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button
          variant="quiet"
          aria-label={`${orderNo} 다시 견적 받기`}
          className={className}
        >
          다시 견적 받기
        </Button>
      </DialogTrigger>
      <DialogContent>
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
        {error && (
          <DialogBody>
            <p
              role="alert"
              className="text-label break-keep text-danger wrap-anywhere"
            >
              {error}
            </p>
          </DialogBody>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="secondary" disabled={pending}>
              닫기
            </Button>
          </DialogClose>
          <Button
            variant="primary"
            loading={pending}
            loadingText="견적 만드는 중"
            onClick={() => void submit()}
          >
            새 견적 만들기
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
