'use client';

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

/**
 * 이대로 받으면 운영자 확인으로 가는 견적을 받기 전에 한 번 더 묻는다.
 * 서버(finalize)에는 확인 장치가 없고 검토 중에는 고치거나 철회할 수 없어서, 05 조건 바꾸기(acceptReview)처럼 화면에서 확인받는다.
 * 열면 첫 버튼(조건 고치기)에 포커스가 간다
 */
export function FinalizeConfirm({
  open,
  onOpenChange,
  onConfirm,
}: Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}>) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader showCloseButton={false}>
          <DialogTitle>운영자 확인이 필요해요</DialogTitle>
          <DialogDescription>
            <Sentences text="확인하는 동안에는 견적을 고칠 수 없어요. 결과는 메일로 알려드릴게요." />
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button>조건 고치기</Button>
          </DialogClose>
          <Button variant="primary" onClick={onConfirm}>
            이대로 받기
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
