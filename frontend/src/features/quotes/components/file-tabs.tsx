'use client';

import { X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { MiddleTruncate } from '@/components/ui/middle-truncate';
import { cn } from '@/lib/utils';
import type { DraftQuoteItem } from '../api/quotes-api';
import { READINESS_LABEL, type ItemReadiness } from '../utils/item-readiness';

type FileTabsProps = {
  items: { item: DraftQuoteItem; readiness: ItemReadiness }[];
  selectedNo: number | undefined;
  onSelect: (itemNo: number) => void;
  onAdd: () => void;
  /** 고른 탭의 ✕를 누름. 없으면 ✕를 두지 않는다 */
  onRemove?: (item: DraftQuoteItem) => void;
  /** ✕를 누를 수 없을 때 (AI가 글을 읽는 중 · 견적 받는 중 · 빼는 중) */
  removeDisabled?: boolean;
  /** 더 넣을 수 없을 때 (품목 상한 · 견적 받는 중) */
  addDisabled?: boolean;
  /** 이대로 받으면 운영자 확인으로 가는 품목 (가격 미리보기 reviewItemNos) */
  reviewItemNos?: ReadonlySet<number>;
};

/**
 * 올린 파일 탭. 준비되지 않은 탭에 할 일(재질 필요 · 분석 중 등)을 보인다(docs/screens.md 5장 6번).
 * 검토 대상 품목은 06 검토 중 화면처럼 연한 경고색 바탕에 '검토 대상'을 쓴다.
 * 고른 탭 안 오른쪽 끝에 빼기 ✕를 둔다(구분선 없이 탭 하나, 5장 8번 · docs/ui-rules.md 4.1).
 * 탭 버튼 안에 버튼을 넣을 수 없어 탭 테두리는 목록 칸(li)이 그리고, 그 안에 탭 버튼과 ✕를 나란히 둔다.
 * 와이어프레임 v1.1의 '말로 만들기' 입구는 말로 만들기를 이 화면에 잇는 S15P31D110-236에서 붙인다('준비 중'으로 두지 않는다, 5장 46번)
 */
export function FileTabs({
  items,
  selectedNo,
  onSelect,
  onAdd,
  onRemove,
  removeDisabled = false,
  addDisabled = false,
  reviewItemNos,
}: Readonly<FileTabsProps>) {
  return (
    <ul aria-label="올린 파일" className="flex flex-wrap items-center gap-1.5">
      {items.map(({ item, readiness }) => {
        const selected = item.itemNo === selectedNo;
        const target = reviewItemNos?.has(item.itemNo) ?? false;
        const label = target
          ? ({ text: '검토 대상', tone: 'warning' } as const)
          : READINESS_LABEL[readiness];
        const removable = selected && onRemove !== undefined;
        let tabPadding = 'pr-3.5';
        if (removable) tabPadding = 'pr-1';
        else if (label) tabPadding = 'pr-2';
        return (
          <li
            key={item.itemNo}
            className={cn(
              'flex min-h-11 max-w-64 items-center rounded-button border border-input text-label transition-colors',
              'hover:bg-secondary',
              selected && 'border-primary bg-info-bg font-semibold',
              target && 'bg-warning-bg hover:bg-warning-bg',
              selected && !target && 'hover:bg-info-bg',
            )}
          >
            <button
              type="button"
              aria-current={selected || undefined}
              data-item-no={item.itemNo}
              onClick={() => onSelect(item.itemNo)}
              className={cn(
                'inline-flex min-h-11 min-w-0 items-center gap-2 rounded-button py-1 pl-3.5',
                tabPadding,
              )}
            >
              <MiddleTruncate text={item.file.name} className="font-mono" />
              {label && (
                <Badge tone={label.tone} icon={null}>
                  {label.text}
                </Badge>
              )}
            </button>
            {removable && (
              <Button
                variant="quiet"
                size="icon-sm"
                aria-label={`${item.file.name} 빼기`}
                disabled={removeDisabled}
                onClick={() => onRemove(item)}
                className="mr-1.5 text-foreground"
              >
                <X aria-hidden="true" />
              </Button>
            )}
          </li>
        );
      })}
      <li>
        <Button onClick={onAdd} disabled={addDisabled} className="min-h-11">
          파일 추가
        </Button>
      </li>
    </ul>
  );
}
