'use client';

import { useEffect, useRef, useState } from 'react';
import { CircleAlert, LoaderCircle, X } from 'lucide-react';
import { MiddleTruncate } from '@/components/ui/middle-truncate';
import { cn } from '@/lib/utils';
import { isProblem, isUploading, type UploadItem } from '../utils/upload-items';

type UploadChipsProps = {
  items: UploadItem[];
  /** 미리보기 칸에 보이는 파일 */
  selectedKey: string | null;
  onSelect: (key: string) => void;
  onRemove: (key: string) => void;
  /** 견적을 만드는 중처럼 파일을 바꾸면 안 될 때 */
  disabled?: boolean;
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
export function UploadChips({
  items,
  selectedKey,
  onSelect,
  onRemove,
  disabled = false,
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
    if (!focusKey || !list || list.scrollWidth <= list.clientWidth) return;
    const chip = chipRefs.current.get(focusKey)?.parentElement;
    if (!chip) return;
    // 페이지는 움직이지 않고 칩 줄 안에서만 민다. 이미 다 보이면 그대로 둔다
    const box = list.getBoundingClientRect();
    const rect = chip.getBoundingClientRect();
    // 앞뒤 끝 흐린 자리(2.5rem)에 걸리면 덜 보인 것으로 친다. 맨 앞 · 맨 끝 칩은 그 끝이 흐리지 않아 칩 줄 끝까지 밀면 된다
    const fade = 40;
    const leftLimit = list.scrollLeft > 1 ? box.left + fade : box.left;
    if (rect.left >= leftLimit && rect.right <= box.right - fade) return;
    const left =
      rect.left < leftLimit
        ? list.scrollLeft + rect.left - box.left - fade
        : list.scrollLeft + rect.right - box.right + fade;
    list.scrollTo?.({ left, behavior: 'smooth' });
  }, [focusKey, items.length]);

  // 앞뒤로 더 있는 쪽 끝만 흐린다. 맨 앞이면 왼쪽은 흐리지 않는다
  const [edges, setEdges] = useState({ before: false, after: false });
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const measure = () => {
      const before = list.scrollLeft > 1;
      const after = list.scrollLeft + list.clientWidth < list.scrollWidth - 1;
      setEdges((prev) =>
        prev.before === before && prev.after === after
          ? prev
          : { before, after },
      );
    };
    measure();
    list.addEventListener('scroll', measure, { passive: true });
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(measure);
    observer?.observe(list);
    return () => {
      list.removeEventListener('scroll', measure);
      observer?.disconnect();
    };
  }, [items.length]);

  // 세로 휠을 칩 줄 가로 밀기로 바꾼다. 넘치지 않거나 그쪽 끝에 닿았으면 페이지 스크롤에 맡긴다
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const onWheel = (event: WheelEvent) => {
      if (list.scrollWidth <= list.clientWidth) return;
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      const atStart = list.scrollLeft <= 0;
      const atEnd = list.scrollLeft + list.clientWidth >= list.scrollWidth - 1;
      if ((event.deltaY < 0 && atStart) || (event.deltaY > 0 && atEnd)) return;
      event.preventDefault();
      list.scrollLeft += event.deltaY;
    };
    list.addEventListener('wheel', onWheel, { passive: false });
    return () => list.removeEventListener('wheel', onWheel);
  }, []);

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
      style={{ maskImage: edgeMask(edges.before, edges.after) }}
    >
      {items.map((item, index) => {
        const selected = item.key === selectedKey;
        const problem = isProblem(item);
        const uploading = isUploading(item);
        const percent = Math.round(item.progress * 100);
        return (
          <li
            key={item.key}
            className={cn(
              // 누르는 자리 44px(docs/ui-rules.md 2.4). 고른 칩은 테두리를 두껍게 해 문제 칩(빨강)이어도 고른 것이 보인다
              'flex h-11 max-w-60 shrink-0 items-center rounded-button border bg-card transition-colors',
              problem
                ? 'border-danger'
                : selected
                  ? 'border-primary'
                  : 'border-border',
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
              <span className="min-w-0 font-mono">
                <MiddleTruncate text={item.name} />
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
              <span className="sr-only">
                {problem
                  ? ` 올리지 못함`
                  : uploading
                    ? ` 올리는 중`
                    : item.status === 'done'
                      ? ' 올림'
                      : ''}
              </span>
            </button>
            <button
              type="button"
              aria-label={`${item.name} 빼기`}
              onClick={() => remove(index)}
              disabled={disabled}
              // 칩 높이만큼 누르는 자리를 두고(44 × 44) 앞 고르기 버튼을 덮지 않는다. 바탕은 가운데 원만
              className="group grid h-full w-11 shrink-0 place-items-center rounded-r-button text-muted-foreground hover:text-foreground disabled:opacity-60"
            >
              <span className="grid size-8 place-items-center rounded-full group-hover:bg-accent">
                <X className="size-4" aria-hidden="true" />
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** 칩 줄 앞뒤 흐림. 더 있는 쪽만 2.5rem 흐린다 */
function edgeMask(before: boolean, after: boolean) {
  if (!before && !after) return undefined;
  const start = before ? 'transparent, black 2.5rem' : 'black';
  const end = after ? 'black calc(100% - 2.5rem), transparent' : 'black';
  return `linear-gradient(to right, ${start}, ${end})`;
}
