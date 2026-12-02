'use client';

import { useRef, useState, type ComponentProps } from 'react';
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
import { deleteAddress, type SavedAddress } from '../api/addresses-api';
import {
  ADDRESS_MESSAGES,
  addressLine,
  addressName,
} from '../utils/address-form';

/**
 * 배송지를 지울 때 한 번 묻는다 (DELETE /me/addresses/{addressId}). 확인 창이라 버튼은 글자 버튼이고
 * 되돌릴 수 없어 '삭제하기'만 빨간 글자다(docs/ui-rules.md 2.11 · 2.12). 묻는 말 아래에는 어느 배송지인지만 보인다.
 * 지웠거나 이미 없는 배송지(404)면 onDeleted가 목록을 다시 불러온 뒤 닫는다. 지우는 동안에는 닫지 않는다
 */
export function DeleteAddressDialog({
  address,
  onOpenChange,
  onDeleted,
  onCloseAutoFocus,
}: Readonly<{
  /** 지울 배송지. null이면 닫혀 있다 */
  address: SavedAddress | null;
  onOpenChange: (open: boolean) => void;
  onDeleted: (address: SavedAddress) => Promise<void>;
  /** 닫힌 뒤 포커스를 옮길 곳 (지운 줄은 없어져 연 버튼으로 돌아갈 수 없다) */
  onCloseAutoFocus?: ComponentProps<typeof DialogContent>['onCloseAutoFocus'];
}>) {
  // 닫히는 동안에도 배송지 정보를 그대로 두어 창 높이가 튀지 않게 한다
  const [shown, setShown] = useState(address);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 같은 틱에 두 번 눌려도 요청은 하나만 (버튼이 잠기기 전)
  const sending = useRef(false);

  // 열 때마다 처음 상태로 연다. 앞의 실패 문구를 남기지 않는다
  const [wasOpen, setWasOpen] = useState(false);
  if ((address !== null) !== wasOpen) {
    setWasOpen(address !== null);
    if (address !== null) {
      setShown(address);
      setPending(false);
      setError(null);
    }
  }

  const confirm = async () => {
    if (!shown || sending.current) return;
    sending.current = true;
    setPending(true);
    setError(null);
    try {
      try {
        await deleteAddress(shown.addressId);
      } catch (error_) {
        // 이미 없는 배송지(다른 탭에서 지움)는 바라던 결과와 같아 지운 것으로 본다
        if (!isApiError(error_, 'NOT_FOUND')) throw error_;
      }
      await onDeleted(shown);
    } catch {
      setError(ADDRESS_MESSAGES.deleteFailed);
    } finally {
      sending.current = false;
      setPending(false);
    }
  };

  return (
    <Dialog
      open={address !== null}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
    >
      <DialogContent size="confirm" onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader showCloseButton={false}>
          <DialogTitle>배송지를 삭제할까요?</DialogTitle>
        </DialogHeader>
        <DialogBody className="grid gap-3">
          {/* 어느 배송지인지가 창의 설명이다 */}
          {shown && (
            <DialogDescription asChild>
              <p className="grid gap-0.5 rounded-card bg-secondary px-3 py-2 text-label wrap-anywhere text-foreground">
                <span className="font-bold">{addressName(shown)}</span>
                <span className="text-muted-foreground">
                  {addressLine(shown)}
                </span>
              </p>
            </DialogDescription>
          )}
          {error && (
            <p role="alert" className="text-label text-pretty text-danger">
              {error}
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="quiet" disabled={pending}>
              취소
            </Button>
          </DialogClose>
          <Button
            variant="quiet-danger"
            loading={pending}
            loadingText="삭제하는 중"
            onClick={confirm}
          >
            삭제하기
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
