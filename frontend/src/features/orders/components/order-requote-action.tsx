'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { Checkbox } from '@/components/ui/checkbox';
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
import { MiddleTruncate } from '@/components/ui/middle-truncate';
import { quoteEditPath } from '@/features/quotes/utils/quote-route';
import { formatQuantity } from '@/lib/format';
import {
  createRequoteFromOrder,
  type OrderItem,
} from '../api/order-detail-api';
import { requoteErrorMessage } from '../utils/requote-error';
import { applyRequoteDueDate, RequoteDueField } from './requote-due-field';

function requoteError(error: unknown, items: OrderItem[]): ReactNode {
  return requoteErrorMessage(error, {
    notFound: '내 주문 목록에서 다시 확인해주세요.',
    unusableFile: (itemNo) => {
      const item = items.find((candidate) => candidate.itemNo === itemNo);
      const name = item?.fileName ?? item?.itemNo;
      return name
        ? `${name} 파일을 사용할 수 없어요. 이 품목을 빼고 다시 시도해주세요.`
        : '사용할 수 없는 파일이 있어요. 해당 품목을 빼고 다시 시도해주세요.';
    },
  });
}

/**
 * 품목 카드 맨 아래 '다시 견적 받기'. 결제 전에도 다른 상태와 같은 카드 폭 테두리 버튼이다
 * (결제 전만 글자 버튼이라 품목 이름 줄과 어긋나 보였다, QA 100. 입금 안내는 입금 계좌 카드가 맡는다)
 */
export function OrderRequoteAction({
  orderNo,
  items,
}: Readonly<{
  orderNo: string;
  items: OrderItem[];
}>) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ReactNode>(null);
  const [dueDate, setDueDate] = useState<string | null>(null);
  // 다시 보내면 서버에서 견적이 한 장 더 생겨 화면 이동이 끝날 때까지 잠근다.
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const itemNos = items
    .map(({ itemNo }) => itemNo)
    .filter((itemNo) => selected.has(itemNo));

  function changeOpen(next: boolean) {
    if (request.current) return;
    if (next) {
      setSelected(new Set(items.map(({ itemNo }) => itemNo)));
      setError(null);
      setDueDate(null);
    }
    setOpen(next);
  }

  function toggle(itemNo: string, checked: boolean) {
    setSelected((before) => {
      const next = new Set(before);
      if (checked) next.add(itemNo);
      else next.delete(itemNo);
      return next;
    });
    setError(null);
  }

  async function submit() {
    if (!itemNos.length || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError(null);
    try {
      const { quoteNo } = await createRequoteFromOrder(
        orderNo,
        itemNos,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      await applyRequoteDueDate(quoteNo, dueDate);
      if (!controller.signal.aborted) router.push(quoteEditPath(quoteNo));
    } catch (failure) {
      if (controller.signal.aborted) return;
      setError(requoteError(failure, items));
      request.current = null;
      setPending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button variant="secondary" className="w-full">
          다시 견적 받기
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader showCloseButton={false}>
          <DialogTitle>다시 견적 받기</DialogTitle>
          <DialogDescription>
            선택한 품목의 파일로 새 견적을 만들어요. 금액은 현재 정책으로
            계산돼요.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="grid gap-3">
          {/* fieldset과 줄 묶음(grid 열)은 기본 최소 폭이 내용 폭이라 긴 파일 이름이 대화상자 밖으로 넘친다.
              min-w-0 · grid-cols-1로 가운데 줄임이 일하게 한다 */}
          <fieldset disabled={pending} className="min-w-0">
            <legend className="mb-1 text-label font-semibold">
              견적에 넣을 품목
            </legend>
            <div className="grid grid-cols-1 divide-y divide-border">
              {items.map((item) => (
                <label
                  key={item.itemNo}
                  className="flex min-h-11 items-center gap-3 py-2 text-label"
                >
                  <Checkbox
                    checked={selected.has(item.itemNo)}
                    onChange={(event) =>
                      toggle(item.itemNo, event.currentTarget.checked)
                    }
                  />
                  <MiddleTruncate
                    text={item.fileName ?? item.itemNo}
                    className="flex-1 font-mono"
                  />
                  <span className="shrink-0 text-muted-foreground">
                    {formatQuantity(item.quantity)}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <p role="status" className="text-label text-muted-foreground">
            {itemNos.length}개 품목 선택
          </p>
          <RequoteDueField
            value={dueDate}
            onChange={setDueDate}
            disabled={pending}
          />
          {error && (
            <p role="alert" className="text-label text-danger wrap-anywhere">
              {error}
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="secondary" disabled={pending}>
              돌아가기
            </Button>
          </DialogClose>
          <Button
            disabled={itemNos.length === 0}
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
