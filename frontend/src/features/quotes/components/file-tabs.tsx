'use client';

import { useEffect, useRef } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { MiddleTruncate } from '@/components/ui/middle-truncate';
import { cn } from '@/lib/utils';
import type { DraftQuoteItem } from '../api/quotes-api';
import { READINESS_LABEL, type ItemReadiness } from '../utils/item-readiness';

/** 휴대폰 칩 줄 오른쪽 끝 흐림 폭 (pr-10 = 2.5rem) */
const FADE_PX = 40;
/** 휴대폰 칩 줄 왼쪽 여백 (pl-4) */
const GUTTER_PX = 16;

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
 * 휴대폰은 한 줄로 두고 옆으로 밀어 보며, 오른쪽 끝을 흐려 더 있음을 알린다(와이어프레임 v1.1 QuoteNewMobile, docs/screens.md 5장 58번).
 * 끝까지 밀면 마지막 칩이 흐린 자리를 벗어나도록 오른쪽 여백을 흐림 폭만큼 두고, 포커스 선(3px + 3px 띄움)이 잘리지 않게 위아래 여백을 둔다.
 * 다른 곳('다음 모델' · 대화의 파일 이름)에서 고르면 고른 칩이 보이게 줄만 옆으로 민다.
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
  const listRef = useRef<HTMLUListElement>(null);
  // 고른 칩이 줄 밖(또는 흐린 끝)에 있으면 줄만 옆으로 민다. scrollIntoView는 화면 전체를 위로 끌어올려 쓰지 않는다
  useEffect(() => {
    const list = listRef.current;
    const chip = list?.querySelector('[aria-current]');
    if (!list || !chip || list.scrollWidth <= list.clientWidth) return;
    const box = list.getBoundingClientRect();
    const rect = chip.getBoundingClientRect();
    if (rect.left < box.left + GUTTER_PX) {
      list.scrollLeft -= box.left + GUTTER_PX - rect.left;
    } else if (rect.right > box.right - FADE_PX) {
      list.scrollLeft += rect.right - (box.right - FADE_PX);
    }
  }, [selectedNo]);

  return (
    <ul
      ref={listRef}
      aria-label="올린 파일"
      className="flex flex-wrap items-center gap-1.5 max-md:flex-nowrap max-md:overflow-x-auto max-md:py-2 max-md:pr-10 max-md:pl-4 max-md:mask-r-from-[calc(100%-2.5rem)] max-md:[scrollbar-width:none]"
    >
      {items.map(({ item, readiness }) => {
        const selected = item.itemNo === selectedNo;
        const target = reviewItemNos?.has(item.itemNo) ?? false;
        const label = target
          ? ({ text: '검토 대상', tone: 'warning' } as const)
          : READINESS_LABEL[readiness];
        return (
          <li key={item.itemNo} className="shrink-0">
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
      <li className="shrink-0">
        <Button onClick={onAdd} disabled={addDisabled} className="min-h-11">
          파일 추가
        </Button>
      </li>
    </ul>
  );
}
