'use client';

import { TriangleAlert } from 'lucide-react';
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
 * 이대로 받으면 운영자 확인으로 가는 견적을 받기 전에 한 번 더 묻는다 (02 견적 받기 · 05-2 다음 차수 견적 받기).
 * 검토 중에는 고치거나 철회할 수 없어서 확인받는다. 두 곳 모두 서버도 확인을 요구해
 * (acceptReview · 409 REVIEW_CONFIRMATION_REQUIRED) 이 창으로 받은 확인을 보낸다.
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
      <DialogContent size="confirm">
        <DialogHeader showCloseButton={false}>
          {/* 견적을 고칠 수 없게 되는 일이라 경고색 아이콘 · 제목으로 둔다 (2026-11-13 QA 89번) */}
          <DialogTitle className="flex items-center gap-2 text-warning">
            <TriangleAlert aria-hidden="true" className="size-5 shrink-0" />
            운영자 확인이 필요해요
          </DialogTitle>
          <DialogDescription>
            <Sentences text="확인하는 동안에는 견적을 고칠 수 없어요. 결과는 메일로 알려드릴게요." />
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="quiet">조건 고치기</Button>
          </DialogClose>
          <Button variant="quiet-primary" onClick={onConfirm}>
            이대로 받기
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
