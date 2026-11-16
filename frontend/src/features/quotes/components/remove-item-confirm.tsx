'use client';

import { useState, type ComponentProps } from 'react';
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
import { MiddleTruncate } from '@/components/ui/middle-truncate';
import type { DraftQuoteItem } from '../api/quotes-api';

/**
 * 02 파일 탭 ✕를 누르면 한 번 묻는다 (docs/screens.md 5장 8 · 55번).
 * 되돌릴 수 없는 일이라 '삭제하기'를 꽉 찬 빨강으로 둔다. 설명 대신 지울 파일 이름만 두고 여백을 줄인 작은 창이다(S15P31D110-345).
 * 열면 앞의 '취소'에 포커스가 간다.
 * 빼는 동안에는 닫지 않고, 다시 할 수 있는 실패는 창 안에 빨간 문구 한 줄로 알린다(공통 대화상자 확인용 쓰임)
 */
export function RemoveItemConfirm({
  item,
  lastItem = false,
  pending,
  error,
  onOpenChange,
  onConfirm,
  onCloseAutoFocus,
}: Readonly<{
  /** 뺄 품목. null이면 닫혀 있다 */
  item: DraftQuoteItem | null;
  lastItem?: boolean;
  pending: boolean;
  error: string | null;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  /** 닫힌 뒤 포커스를 옮길 곳 (뺀 탭은 없어져 연 버튼으로 돌아갈 수 없다) */
  onCloseAutoFocus?: ComponentProps<typeof DialogContent>['onCloseAutoFocus'];
}>) {
  // 닫히는 동안(사라지는 움직임)에도 파일 이름을 그대로 두어 창 높이가 튀지 않게 한다
  const [shown, setShown] = useState(item);
  if (item !== null && item !== shown) setShown(item);
  return (
    <Dialog
      open={item !== null}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
    >
      {/* 확인 창 공통 크기 · 여백과 글자 버튼 (docs/ui-rules.md 2.11, S15P31D110-380) */}
      <DialogContent size="confirm" onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader showCloseButton={false}>
          <DialogTitle>파일을 삭제할까요?</DialogTitle>
          <DialogDescription>
            {shown && (
              <MiddleTruncate
                text={shown.file.name}
                className="font-filename"
              />
            )}
            {lastItem && (
              <span className="mt-2 block">
                마지막 파일을 삭제하면 작성 중 견적도 삭제돼요.
              </span>
            )}
          </DialogDescription>
        </DialogHeader>
        {error && (
          <DialogBody>
            {/* 두 문장이어도 한 줄로 이어 쓴다 (docs/screens.md 5장 57번) */}
            <p role="alert" className="text-label text-pretty text-danger">
              {error}
            </p>
          </DialogBody>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="quiet" disabled={pending}>
              취소
            </Button>
          </DialogClose>
          {/* 되돌릴 수 없는 일: 빨간 글자 */}
          <Button
            variant="quiet-danger"
            loading={pending}
            loadingText="삭제하는 중"
            onClick={onConfirm}
          >
            삭제하기
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
