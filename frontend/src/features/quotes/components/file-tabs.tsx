'use client';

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
  /** 더 넣을 수 없을 때 (품목 상한 · 견적 받는 중) */
  addDisabled?: boolean;
  /** 이대로 받으면 운영자 확인으로 가는 품목 (가격 미리보기 reviewItemNos) */
  reviewItemNos?: ReadonlySet<number>;
};

/**
 * 올린 파일 탭. 준비되지 않은 탭에 할 일(재질 필요 · 분석 중 등)을 보인다(docs/screens.md 5장 6번).
 * 검토 대상 품목은 06 검토 중 화면처럼 연한 경고색 바탕에 '검토 대상'을 쓴다.
 * 파일 빼기는 품목 빼기 API가 생기면 선택한 탭 안에 ✕로 붙인다(5장 8번, 4장).
 * 와이어프레임 v1.1의 '말로 만들기' 입구는 말로 만들기를 이 화면에 잇는 S15P31D110-236에서 붙인다('준비 중'으로 두지 않는다, 5장 46번)
 */
export function FileTabs({
  items,
  selectedNo,
  onSelect,
  onAdd,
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
        return (
          <li key={item.itemNo}>
            <button
              type="button"
              aria-current={selected || undefined}
              onClick={() => onSelect(item.itemNo)}
              className={cn(
                'inline-flex min-h-11 max-w-64 items-center gap-2 rounded-button border border-input py-1 pl-3.5 text-label transition-colors',
                'hover:bg-secondary',
                label ? 'pr-2' : 'pr-3.5',
                selected && 'border-primary bg-info-bg font-semibold',
                target && 'bg-warning-bg hover:bg-warning-bg',
              )}
            >
              <MiddleTruncate text={item.file.name} className="font-mono" />
              {label && (
                <Badge tone={label.tone} icon={null}>
                  {label.text}
                </Badge>
              )}
            </button>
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
