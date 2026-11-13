'use client';

import { useEffect, useRef } from 'react';
import { Plus, X } from 'lucide-react';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { ProgressMark } from '@/features/model-jobs/components/progress-mark';
import { Button } from '@/components/ui/button';
import { Menu } from '@/components/ui/menu';
import { MiddleTruncate } from '@/components/ui/middle-truncate';
import { cn } from '@/lib/utils';
import { modelDisplayName } from '@/features/files/utils/model-file';
import { revealChip, useChipStrip } from '@/shared/hooks/use-chip-strip';
import type { DraftQuoteItem } from '../api/quotes-api';
import { READINESS_LABEL, type ItemReadiness } from '../utils/item-readiness';

/** 칩 줄 왼쪽에 남길 여백 (휴대폰 pl-4) */
const GUTTER_PX = 16;
/** '추가' 버튼: 견적 시작 화면 '파일 추가'처럼 점선 테두리 · 흐린 글. 머리 줄 오른쪽 끝에 붙인다 */
const ADD_BUTTON =
  'ml-auto shrink-0 border-dashed border-border px-3 text-muted-foreground hover:border-muted-foreground hover:bg-transparent hover:text-foreground';

/** 파일 칩 · 말로 만드는 칩 테두리 칸. 보이는 높이 36px(누르는 영역은 칩 버튼이 44px로 넓힌다) */
const chipClassName =
  'flex min-h-9 max-w-80 shrink-0 items-center rounded-button border border-input text-label transition-colors hover:bg-secondary';
/** 칩 안 고르는 버튼. 보이는 높이는 36px, ::after로 위아래 4px씩 넓혀 44px를 지킨다(테두리 안쪽 기준이라 5px) */
const chipButtonClassName =
  'relative inline-flex min-h-9 min-w-0 items-center gap-2 rounded-button py-1 pl-3.5 after:absolute after:inset-x-0 after:-inset-y-1.25';

type FileTabsProps = {
  items: { item: DraftQuoteItem; readiness: ItemReadiness }[];
  selectedNo: number | undefined;
  onSelect: (itemNo: number) => void;
  onAdd: () => void;
  /** 고른 탭의 ✕를 누름. 없으면 ✕를 두지 않는다 */
  onRemove?: (item: DraftQuoteItem) => void;
  /** ✕를 누를 수 없을 때 (AI가 글을 읽는 중 · 견적 받는 중 · 삭제하는 중) */
  removeDisabled?: boolean;
  /** 더 넣을 수 없을 때 (품목 상한 · 견적 받는 중) */
  addDisabled?: boolean;
  /** 이대로 받으면 운영자 확인으로 가는 품목 (가격 미리보기 reviewItemNos) */
  reviewItemNos?: ReadonlySet<number>;
  /** 말로 만드는 모델 칩. 아직 견적 품목이 아니라 파일 칩 뒤에 하나만 둔다 (S15P31D110-236) */
  gen?: GenChip;
  /** '추가' 메뉴의 '말로 만들기'. 있으면 '파일 추가' 대신 '+ 추가' 메뉴(파일 · 말로 만들기)를 둔다 */
  onAddText?: () => void;
};

type GenChip = {
  name: string;
  badge: { text: string; tone: BadgeTone; busy?: boolean } | null;
  /** 다 만들었는데 아직 안 본 결과가 있으면 점 (useDoneNotice.unseen) */
  dot: boolean;
  selected: boolean;
  onSelect: () => void;
  /** 고른 칩의 ✕. 없으면 두지 않는다 (만드는 중에는 '그만 만들기'를 쓴다) */
  onRemove?: () => void;
};

/**
 * 올린 파일 탭. 준비되지 않은 탭에 할 일(재질 필요 · 분석 중 등)을 보인다(docs/screens.md 5장 6번).
 * 검토 대상 품목은 06 검토 중 화면처럼 연한 경고색 바탕에 '검토 대상'을 쓴다.
 * 고른 탭 안 오른쪽 끝에 삭제 ✕를 둔다(구분선 없이 탭 하나, 5장 8번 · docs/ui-rules.md 4.1).
 * 탭 버튼 안에 버튼을 넣을 수 없어 탭 테두리는 목록 칸(li)이 그리고, 그 안에 탭 버튼과 ✕를 나란히 둔다.
 * 모든 폭에서 한 줄로 두고 옆으로 밀어 본다. 앞뒤로 더 있는 쪽 끝을 흐리고, 마우스 휠도 옆으로 민다(견적 시작 화면과 같음)
 * (줄을 바꾸면 파일이 많을 때 3D 미리보기가 줄고 줄마다 칩이 들쭉날쭉했다, S15P31D110-345).
 * 다른 곳('다음 모델' · 대화의 파일 이름)에서 고르면 고른 칩이 보이게 줄만 옆으로 민다.
 * 말로 만드는 모델은 파일 칩 뒤에 칩 하나로 둔다(배지 '확인 필요' · '만드는 중' · '확정 필요', 안 본 결과면 점).
 * '+ 추가'는 줄 밖 머리 줄 오른쪽 끝에 늘 보이게 두고(점선, 견적 시작 화면 '파일 추가'와 같음), 메뉴에서 파일을 더 올리거나 말로 만들기를 시작한다 (와이어프레임 v1.1, S15P31D110-236)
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
  gen,
  onAddText,
}: Readonly<FileTabsProps>) {
  const listRef = useRef<HTMLUListElement>(null);
  // 앞뒤로 더 있는 쪽 끝만 흐리고, 세로 휠을 옆으로 밀기로 바꾼다 (견적 시작 화면 칩 줄과 같은 훅).
  // 칩 수가 바뀌면(파일 · 말로 만드는 칩) 다시 잰다
  const maskImage = useChipStrip(listRef, items.length + (gen ? 1 : 0));
  // 다른 곳('다음 모델' · 대화의 파일 이름)에서 고르면 고른 칩이 보이게 줄만 옆으로 민다
  useEffect(() => {
    const list = listRef.current;
    const chip = list?.querySelector('[aria-current]');
    if (list && chip) revealChip(list, chip, { gutter: GUTTER_PX });
  }, [selectedNo, gen?.selected]);

  return (
    <div className="flex min-w-0 flex-1 items-center gap-3 max-md:gap-1.5 max-md:pr-4">
      <ul
        ref={listRef}
        aria-label="올린 파일"
        // 포커스 선(2px + 2px 띄움)이 잘리지 않게 위아래 · 양끝 여백을 둔다. 스크롤 막대는 숨긴다
        className="flex min-w-0 flex-nowrap items-center gap-1.5 overflow-x-auto px-1 py-1.5 [scrollbar-width:none] max-md:pl-4"
        style={{ maskImage }}
      >
        {items.map(({ item, readiness }) => {
          const displayName = modelDisplayName(item.file.name);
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
                // 배지('교체 필요' 등)와 ✕가 붙어도 짧은 파일 이름은 잘리지 않을 폭
                chipClassName,
                selected && 'border-primary bg-info-bg font-semibold',
                target && 'bg-warning-bg hover:bg-warning-bg',
                selected && !target && 'hover:bg-info-bg',
              )}
            >
              <button
                type="button"
                aria-current={selected || undefined}
                aria-label={`${item.file.name}${label ? ` ${label.text}` : ''}`}
                data-item-no={item.itemNo}
                onClick={() => onSelect(item.itemNo)}
                className={cn(chipButtonClassName, tabPadding)}
              >
                <MiddleTruncate text={displayName} className="font-mono" />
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
                  aria-label={`${item.file.name} 삭제`}
                  disabled={removeDisabled}
                  onClick={() => onRemove(item)}
                  className="mr-0.5 size-7 text-foreground"
                >
                  <X aria-hidden="true" />
                </Button>
              )}
            </li>
          );
        })}
        {gen && <GenTab {...gen} removeDisabled={removeDisabled} />}
      </ul>
      {/* 칩 수와 상관없이 머리 줄 오른쪽 끝에 둔다. 견적 시작 화면 '파일 추가'와 같은 점선 · 흐린 글, 칩과 같은 36px */}
      {onAddText ? (
        <Menu
          trigger={
            <Button size="sm" className={ADD_BUTTON}>
              <Plus aria-hidden="true" />
              추가
            </Button>
          }
          items={[
            {
              id: 'file',
              label: '파일',
              onSelect: onAdd,
              disabled: addDisabled,
            },
            { id: 'text', label: '대화로 만들기', onSelect: onAddText },
          ]}
        />
      ) : (
        <Button
          size="sm"
          onClick={onAdd}
          disabled={addDisabled}
          className={ADD_BUTTON}
        >
          <Plus aria-hidden="true" />
          파일 추가
        </Button>
      )}
    </div>
  );
}

/** 말로 만드는 모델 칩. 파일 칩과 같은 모양이고, 이름은 파일 이름이 아니라 고정폭 글꼴을 쓰지 않는다 */
function GenTab({
  name,
  badge,
  dot,
  selected,
  onSelect,
  onRemove,
  removeDisabled,
}: Readonly<GenChip & { removeDisabled: boolean }>) {
  const removable = selected && onRemove !== undefined;
  let tabPadding = 'pr-3.5';
  if (removable) tabPadding = 'pr-1';
  else if (badge) tabPadding = 'pr-2';
  return (
    <li
      className={cn(
        chipClassName,
        'max-w-64',
        selected && 'border-primary bg-info-bg font-semibold hover:bg-info-bg',
      )}
    >
      <button
        type="button"
        aria-current={selected || undefined}
        data-gen-chip=""
        onClick={onSelect}
        className={cn(chipButtonClassName, tabPadding)}
      >
        {dot && (
          <>
            <span
              aria-hidden="true"
              className="size-2 shrink-0 rounded-full bg-primary"
            />
            <span className="sr-only">새 결과 </span>
          </>
        )}
        <span className="min-w-0 truncate">{name}</span>
        {/* 만드는 중은 글 배지 대신 만드는 단계 목록과 같은 진행 표시를 둔다 */}
        {badge?.busy ? (
          <>
            <ProgressMark size="sm" />
            <span className="sr-only">{badge.text}</span>
          </>
        ) : (
          badge && (
            <Badge tone={badge.tone} icon={null}>
              {badge.text}
            </Badge>
          )
        )}
      </button>
      {removable && (
        <Button
          variant="quiet"
          size="icon-sm"
          aria-label={`${name} 빼기`}
          disabled={removeDisabled}
          onClick={onRemove}
          className="mr-0.5 size-7 text-foreground"
        >
          <X aria-hidden="true" />
        </Button>
      )}
    </li>
  );
}
