'use client';

import { Ellipsis, Plus } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { DraftQuoteItem } from '../api/quotes-api';
import { READINESS_LABEL, type ItemReadiness } from '../utils/item-readiness';

type FileTabsProps = {
  items: { item: DraftQuoteItem; readiness: ItemReadiness }[];
  selectedNo: number | undefined;
  onSelect: (itemNo: number) => void;
  onAdd: () => void;
  /** 더 넣을 수 없을 때 (품목 상한 · 견적 받는 중) */
  addDisabled?: boolean;
};

/**
 * 올린 파일 탭. 탭마다 조건 준비 상태를 보이고(docs/screens.md 5장 6번),
 * 파일 빼기는 탭 메뉴(⋯)에 둔다(5장 8번). 품목 빼기 API가 생기기 전까지 메뉴는 누를 수 없다
 */
export function FileTabs({
  items,
  selectedNo,
  onSelect,
  onAdd,
  addDisabled = false,
}: Readonly<FileTabsProps>) {
  return (
    <ul aria-label="올린 파일" className="flex flex-wrap items-center gap-1.5">
      {items.map(({ item, readiness }) => {
        const selected = item.itemNo === selectedNo;
        const label = READINESS_LABEL[readiness];
        return (
          <li key={item.itemNo} className="flex items-center">
            <button
              type="button"
              aria-current={selected || undefined}
              onClick={() => onSelect(item.itemNo)}
              className={cn(
                'inline-flex min-h-11 max-w-64 items-center gap-2 rounded-l-button border border-r-0 border-input py-1 pr-2 pl-3.5 text-label transition-colors',
                'hover:bg-secondary focus-visible:z-10',
                selected && 'border-primary bg-info-bg font-semibold',
              )}
            >
              <span className="truncate" title={item.file.name}>
                {item.file.name}
              </span>
              <Badge tone={label.tone}>{label.text}</Badge>
            </button>
            <Button
              variant="quiet"
              size="icon"
              disabled
              title="파일 빼기는 준비 중이에요"
              aria-label={`${item.file.name} 메뉴 (파일 빼기 준비 중)`}
              className={cn(
                'rounded-l-none rounded-r-button border-input disabled:border-input disabled:bg-transparent',
                selected && 'border-primary disabled:border-primary',
              )}
            >
              <Ellipsis aria-hidden="true" />
            </Button>
          </li>
        );
      })}
      <li>
        <Button onClick={onAdd} disabled={addDisabled} className="min-h-11">
          <Plus aria-hidden="true" />
          추가
        </Button>
      </li>
    </ul>
  );
}
