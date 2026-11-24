'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { CircleAlert, LoaderCircle, X } from 'lucide-react';
import { MiddleTruncate } from '@/components/ui/middle-truncate';
import { revealChip, useChipStrip } from '@/shared/hooks/use-chip-strip';
import { cn } from '@/lib/utils';
import { modelDisplayName } from '../utils/model-file';
import {
  CHIP_REMOVE_AFTER_RENAME,
  CHIP_RENAME_BEFORE_REMOVE,
  modelExtension,
  RenameButton,
  RenameFileButton,
} from './rename-file';
import { isProblem, isUploading, type UploadItem } from '../utils/upload-items';

type UploadChipsProps = {
  items: UploadItem[];
  /** 미리보기 칸에 보이는 파일 */
  selectedKey: string | null;
  onSelect: (key: string) => void;
  onRemove: (key: string) => void;
  /**
   * 올린 파일 이름을 서버에서 바꾼 뒤 부른다(바뀐 이름, 확장자 포함). 있으면 올린 칩마다 연필을 둔다 (4차 QA 8번).
   * 올리는 중 · 실패한 칩에는 서버 파일이 없어 두지 않는다
   */
  onRenamed?: (key: string, name: string) => void;
  /** 견적을 만드는 중처럼 파일을 바꾸면 안 될 때 */
  disabled?: boolean;
  /** 파일 칩 뒤에 붙일 칩(li). 모델 준비의 말로 만드는 칩 (2차 QA 30번) */
  after?: ReactNode;
  className?: string;
};

/**
 * 올린 파일 칩 줄 (S15P31D110-344). 파일마다 한 줄 카드를 쌓지 않고 칩으로 두어, 파일이 늘어도 미리보기 칸이 줄지 않는다.
 * 고른 칩의 모델을 위 미리보기 칸에 그린다(제작 조건 화면의 파일 칩과 같은 생김새).
 * 상태는 칩 안 작은 표시로: 올리는 중(돌아가는 표시 + %), 문제(빨간 테두리 · ⓘ). 끝나면 표시 없음.
 * 빼기(✕)는 칩마다 두고, 화면 폭과 상관없이 한 줄로 두어 옆으로 민다(두 줄로 넘어가 미리보기 칸이 줄지 않게).
 * 마우스 휠을 굴려도 옆으로 민다. '파일 추가'는 칩 수와 상관없이 같은 자리에 있게 미리보기 머리 줄 끝에 둔다 (S15P31D110-370).
 * 칩을 빼면 포커스를 옆 칩(뒤 → 앞)으로 옮긴다. 마지막 칩이면 이 줄이 사라져 미리보기 칸이 '파일 선택'으로 옮긴다.
 * 올리지 못한 파일이 생기면 그 칩을 보이게 민다(흐린 끝에 숨지 않게) (S15P31D110-344)
 */
/** 칩 상태 글 (화면 읽기용): 실패 · 올리는 중 · 올림, 고르기만 했으면 없음 */
function chipStatusText(problem: boolean, uploading: boolean, done: boolean) {
  if (problem) return '올리지 못함';
  if (uploading) return '올리는 중';
  return done ? '올림' : '';
}

export function UploadChips({
  items,
  selectedKey,
  onSelect,
  onRemove,
  onRenamed,
  disabled = false,
  after,
  className,
}: Readonly<UploadChipsProps>) {
  const listRef = useRef<HTMLUListElement>(null);
  // 칩마다 고르기 버튼 (포커스 옮기기 · 줄 밀기)
  const chipRefs = useRef(new Map<string, HTMLButtonElement>());
  // 뺀 칩 대신 포커스를 받을 칩. 빼기 뒤 다시 그린 다음에 옮긴다
  const focusNext = useRef<string | null>(null);
  const firstProblem = items.find(isProblem)?.key ?? null;

  useEffect(() => {
    const key = focusNext.current;
    if (!key) return;
    focusNext.current = null;
    chipRefs.current.get(key)?.focus();
  });

  // 올리지 못한 칩이 생기면 그 칩을, 아니면 미리보기에 보이는 칩을 칩 줄 안에 보이게 민다(흐린 끝에 숨지 않게)
  const focusKey = firstProblem ?? selectedKey;
  useEffect(() => {
    const list = listRef.current;
    const chip = focusKey
      ? chipRefs.current.get(focusKey)?.parentElement
      : null;
    if (list && chip) revealChip(list, chip, { smooth: true });
  }, [focusKey, items.length]);

  // 앞뒤로 더 있는 쪽 끝만 흐리고, 세로 휠을 옆으로 밀기로 바꾼다 (제작 조건 화면 파일 칩과 같은 훅)
  const maskImage = useChipStrip(listRef, items.length + (after ? 1 : 0));

  const remove = (index: number) => {
    const key = items[index].key;
    focusNext.current = (items[index + 1] ?? items[index - 1])?.key ?? null;
    onRemove(key);
  };

  return (
    <ul
      ref={listRef}
      aria-label="올린 파일"
      className={cn(
        // 늘 한 줄로 옆으로 밀고, 더 있는 쪽 끝을 흐려 알린다(제작 조건 화면 파일 칩과 같음).
        // 위아래 여백은 고른 칩 테두리 · 포커스 선이 잘리지 않게 둔다. 스크롤 막대는 숨긴다
        '-mx-1 flex gap-2 overflow-x-auto px-1 py-1 [scrollbar-width:none]',
        className,
      )}
      style={{ maskImage }}
    >
      {items.map((item, index) => {
        const displayName = modelDisplayName(item.name);
        const selected = item.key === selectedKey;
        const problem = isProblem(item);
        const uploading = isUploading(item);
        const statusText = chipStatusText(
          problem,
          uploading,
          item.status === 'done',
        );
        const percent = Math.round(item.progress * 100);
        // 연필을 두는 칩 (올린 파일 · 고르기만 한 파일)
        const renamable =
          onRenamed !== undefined &&
          ((item.status === 'done' && Boolean(item.fileId)) ||
            item.status === 'selected');
        return (
          <li
            key={item.key}
            className={cn(
              // 누르는 자리 44px(docs/ui-rules.md 2.4). 고른 칩은 테두리를 두껍게 해 문제 칩(빨강)이어도 고른 것이 보인다
              'flex h-11 max-w-72 shrink-0 items-center rounded-button border bg-card transition-colors',
              problem && 'border-danger',
              !problem && (selected ? 'border-primary' : 'border-border'),
              selected &&
                (problem ? 'ring-1 ring-danger' : 'ring-1 ring-primary'),
            )}
          >
            <button
              type="button"
              ref={(node) => {
                if (node) chipRefs.current.set(item.key, node);
                else chipRefs.current.delete(item.key);
              }}
              aria-current={selected || undefined}
              aria-label={`${item.name} ${statusText}`.trim()}
              onClick={() => onSelect(item.key)}
              className="flex h-full min-w-0 items-center gap-1.5 rounded-l-button pl-3 text-label hover:text-foreground"
            >
              {uploading && (
                <LoaderCircle
                  className="size-3.5 shrink-0 animate-spin text-muted-foreground"
                  aria-hidden="true"
                />
              )}
              {problem && (
                <CircleAlert
                  className="size-3.5 shrink-0 text-danger"
                  aria-hidden="true"
                />
              )}
              <span className="min-w-0 font-filename">
                <MiddleTruncate text={displayName} ellipsis="end" />
              </span>
              {item.status === 'sending' && (
                // 진행률은 눈으로만(바뀔 때마다 읽으면 시끄럽다). 화면 읽기는 '올리는 중'을 읽는다
                <span
                  aria-hidden="true"
                  className="shrink-0 text-caption text-muted-foreground tabular-nums"
                >
                  {percent}%
                </span>
              )}
              <span className="sr-only">{statusText}</span>
            </button>
            {/* 이름 옆 연필: 글자 없이 아이콘만 (4차 QA 8번). ✕와 붙여 둔다 (5차 QA 16번) */}
            {onRenamed && item.status === 'done' && item.fileId && (
              <RenameFileButton
                look="chip"
                name={item.name}
                fileId={item.fileId}
                disabled={disabled}
                onRenamed={(name) => onRenamed(item.key, name)}
                className={CHIP_RENAME_BEFORE_REMOVE}
              />
            )}
            {/* 고르기만 한 파일은 아직 서버에 없어 화면에서 바꾸고, 올릴 때 그 이름으로 올린다 */}
            {onRenamed && item.status === 'selected' && (
              <RenameButton
                look="chip"
                name={item.name}
                disabled={disabled}
                onRename={async (stem) =>
                  onRenamed(item.key, `${stem}${modelExtension(item.name)}`)
                }
                className={CHIP_RENAME_BEFORE_REMOVE}
              />
            )}
            <button
              type="button"
              aria-label={`${item.name} 빼기`}
              onClick={() => remove(index)}
              disabled={disabled}
              // 칩 높이만큼 누르는 자리를 두고(44 × 44) 앞 고르기 버튼을 덮지 않는다. 바탕은 가운데 원만
              className={cn(
                'group grid h-full w-11 shrink-0 items-center rounded-r-button text-muted-foreground hover:text-foreground disabled:opacity-60',
                renamable ? CHIP_REMOVE_AFTER_RENAME : 'justify-items-center',
              )}
            >
              <span className="grid size-8 place-items-center rounded-full group-hover:bg-accent">
                <X className="size-4" aria-hidden="true" />
              </span>
            </button>
          </li>
        );
      })}
      {after}
    </ul>
  );
}
