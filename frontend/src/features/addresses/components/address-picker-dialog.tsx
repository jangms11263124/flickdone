'use client';

import { Check } from 'lucide-react';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import type { SavedAddress } from '../api/addresses-api';
import { AddressSummary } from './address-summary';

/**
 * 05-3 주문 확정의 '배송지 목록': 저장한 배송지 중 하나를 고르면 닫으며 받는 분 · 배송 칸을 그 값으로 채운다.
 * 줄 전체가 누를 곳이고, 지금 칸에 채워진 배송지는 파란 테두리와 체크로 알린다(docs/ui-rules.md 2.18).
 * 추가 · 수정 · 삭제는 내 정보의 배송지 카드에서 한다(주문하던 칸을 잃지 않게 여기에는 두지 않는다)
 */
export function AddressPickerDialog({
  open,
  addresses,
  selectedId,
  onOpenChange,
  onPick,
}: Readonly<{
  open: boolean;
  addresses: readonly SavedAddress[];
  /** 지금 칸에 채워진 배송지. 없으면 null */
  selectedId: string | null;
  onOpenChange: (open: boolean) => void;
  onPick: (address: SavedAddress) => void;
}>) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>배송지 목록</DialogTitle>
          <DialogDescription>
            받을 곳을 골라주세요. 배송지는 내 정보에서 추가하거나 고칠 수
            있어요.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="pb-8 max-md:pb-6">
          <ul className="grid gap-2">
            {addresses.map((address) => {
              const selected = address.addressId === selectedId;
              return (
                <li key={address.addressId}>
                  <button
                    type="button"
                    aria-pressed={selected}
                    onClick={() => {
                      onPick(address);
                      onOpenChange(false);
                    }}
                    className={cn(
                      'flex w-full items-start gap-3 rounded-card border border-border p-4 text-left transition-colors hover:bg-secondary',
                      selected &&
                        'border-primary bg-accent ring-1 ring-primary hover:bg-accent',
                    )}
                  >
                    <AddressSummary address={address} />
                    {selected && (
                      <Check
                        aria-hidden="true"
                        className="ml-auto size-5 shrink-0 text-accent-foreground"
                      />
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
