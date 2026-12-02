'use client';

import { useEffect, useRef, type ComponentProps } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Sentences } from '@/components/ui/sentences';

/** 무엇이 사라지는지. 고른 값(확인 카드)은 남는다 */
const STOP_BODY = {
  queued: '기다린 순서가 사라져요. 고른 값은 그대로 남아요.',
  running: '지금까지 만든 모양은 사라져요. 고른 값은 그대로 남아요.',
} as const;

/**
 * '그만 만들기' 확인 창 (docs/ui-rules.md 2.12, docs/screens.md 5장 106번). 카드의 '그만 만들기'(테두리)를 누르면 연다.
 * 만들던 모양 · 기다린 순서는 되돌릴 수 없어 마지막 버튼만 빨간 테두리(`danger`)이고, 열면 앞의 '계속 만들기'에 포커스가 간다.
 * 그만두는 동안에는 닫지 않는다. 끝나면 부모가 닫는다(실패 문구는 카드 버튼 위, 이미 끝난 작업은 지금 상태로 바뀜)
 */
export function StopJobDialog({
  open,
  phase,
  canceling,
  onOpenChange,
  onConfirm,
  onCloseAutoFocus,
}: Readonly<{
  open: boolean;
  /** 차례 기다리기 · 만드는 중. 무엇이 사라지는지가 다르다 */
  phase: keyof typeof STOP_BODY;
  canceling: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  onCloseAutoFocus?: ComponentProps<typeof DialogContent>['onCloseAutoFocus'];
}>) {
  // 같은 틱에 두 번 눌러도 요청은 하나만 (버튼이 '그만두는 중'으로 잠기기 전). 그만두기가 끝나거나 창을 다시 열면 푼다
  const sent = useRef(false);
  useEffect(() => {
    if (!canceling) sent.current = false;
  }, [canceling, open]);
  const confirm = () => {
    if (sent.current) return;
    sent.current = true;
    onConfirm();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!canceling) onOpenChange(next);
      }}
    >
      <DialogContent size="confirm" onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader showCloseButton={false}>
          <DialogTitle>만들기를 그만할까요?</DialogTitle>
          <DialogDescription>
            <Sentences text={STOP_BODY[phase]} />
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="quiet" disabled={canceling}>
              계속 만들기
            </Button>
          </DialogClose>
          <Button
            variant="quiet-danger"
            loading={canceling}
            loadingText="그만두는 중"
            onClick={confirm}
          >
            그만 만들기
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
