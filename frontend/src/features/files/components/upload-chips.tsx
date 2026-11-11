'use client';

import { CircleAlert, LoaderCircle, Plus, X } from 'lucide-react';
import { MiddleTruncate } from '@/components/ui/middle-truncate';
import { cn } from '@/lib/utils';
import { isProblem, isUploading, type UploadItem } from '../utils/upload-items';

type UploadChipsProps = {
  items: UploadItem[];
  /** 미리보기 칸에 보이는 파일 */
  selectedKey: string | null;
  onSelect: (key: string) => void;
  onRemove: (key: string) => void;
  /** 맨 끝 '파일 추가'. 없으면 두지 않는다 */
  onAdd?: () => void;
  /** 견적을 만드는 중처럼 파일을 바꾸면 안 될 때 */
  disabled?: boolean;
  className?: string;
};

/**
 * 올린 파일 칩 줄 (S15P31D110-344). 파일마다 한 줄 카드를 쌓지 않고 칩으로 두어, 파일이 늘어도 미리보기 칸이 줄지 않는다.
 * 고른 칩의 모델을 위 미리보기 칸에 그린다(제작 조건 화면의 파일 칩과 같은 생김새).
 * 상태는 칩 안 작은 표시로: 올리는 중(돌아가는 표시 + %), 문제(빨간 테두리 · ⓘ). 끝나면 표시 없음.
 * 빼기(✕)는 칩마다 두고, 넓으면 여러 줄로 감싸고 좁으면 한 줄로 옆으로 민다
 */
export function UploadChips({
  items,
  selectedKey,
  onSelect,
  onRemove,
  onAdd,
  disabled = false,
  className,
}: Readonly<UploadChipsProps>) {
  return (
    <ul
      aria-label="올린 파일"
      className={cn(
        // 좁으면 한 줄로 옆으로 밀고, 오른쪽 끝을 흐려 더 있음을 알린다(제작 조건 화면 파일 칩과 같음). 끝까지 밀면 마지막 칩이 흐린 자리를 벗어나게 오른쪽 여백
        'flex gap-2 max-md:-mx-1 max-md:overflow-x-auto max-md:py-1 max-md:pr-10 max-md:pl-1 max-md:[mask-image:linear-gradient(to_right,black_calc(100%-2.5rem),transparent)] md:flex-wrap',
        className,
      )}
    >
      {items.map((item) => {
        const selected = item.key === selectedKey;
        const problem = isProblem(item);
        const uploading = isUploading(item);
        const percent = Math.round(item.progress * 100);
        return (
          <li
            key={item.key}
            className={cn(
              'flex h-10 max-w-60 shrink-0 items-center rounded-button border bg-card pr-1 transition-colors',
              selected ? 'border-primary' : 'border-border',
              problem && 'border-danger',
            )}
          >
            <button
              type="button"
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
              onClick={() => onRemove(item.key)}
              disabled={disabled}
              className="relative grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground after:absolute after:-inset-1.5 hover:bg-accent hover:text-foreground disabled:opacity-60"
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          </li>
        );
      })}
      {onAdd && (
        <li className="shrink-0">
          <button
            type="button"
            onClick={onAdd}
            disabled={disabled}
            className="flex h-10 items-center gap-1.5 rounded-button border border-dashed border-border px-3 text-label text-muted-foreground hover:border-muted-foreground hover:text-foreground disabled:opacity-60"
          >
            <Plus className="size-4" aria-hidden="true" />
            파일 추가
          </button>
        </li>
      )}
    </ul>
  );
}
