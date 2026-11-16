'use client';

import { X } from 'lucide-react';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import {
  CHIP_REMOVE_AFTER_RENAME,
  CHIP_RENAME_BEFORE_REMOVE,
  RenameButton,
} from '@/features/files/components/rename-file';
import { cn } from '@/lib/utils';
import { ProgressMark } from './progress-mark';

export type GenUploadChipProps = {
  name: string;
  /** genStatus의 배지 ('확인 필요' · '만드는 중' · '확정 필요' 등). 만드는 중(busy)은 진행 표시로 둔다 */
  badge: { text: string; tone: BadgeTone; busy?: boolean } | null;
  /** 다 만들었는데 아직 안 본 결과가 있으면 점 (useDoneNotice.unseen) */
  dot: boolean;
  selected: boolean;
  onSelect: () => void;
  /** ✕. 없으면 두지 않는다 (만드는 중에는 대화의 '그만 만들기'를 쓴다) */
  onRemove?: () => void;
  /** 확정 전 칩 이름 바꾸기 (4차 QA 8번). 서버 파일이 아직 없어 화면이 들고 있다가 확정할 때 그 이름으로 등록한다 */
  onRename?: (stem: string) => Promise<void>;
  disabled?: boolean;
};

/**
 * 모델 준비 칩 줄(UploadChips)의 말로 만드는 칩 (2차 QA 30번). 대화에 만들 모양을 적으면 올린 파일 칩 뒤에 하나 생긴다.
 * 올린 파일 칩과 같은 높이 · 테두리이고, 이름은 파일 이름이 아니라 고정폭 글꼴을 쓰지 않는다.
 * 확정('이 모양으로 진행')하면 견적 품목이 되어 이 칩 대신 파일 칩으로 보인다
 */
export function GenUploadChip({
  name,
  badge,
  dot,
  selected,
  onSelect,
  onRemove,
  onRename,
  disabled = false,
}: Readonly<GenUploadChipProps>) {
  return (
    <li
      className={cn(
        'flex h-11 max-w-64 shrink-0 items-center rounded-button border bg-card transition-colors',
        selected ? 'border-primary ring-1 ring-primary' : 'border-border',
      )}
    >
      <button
        type="button"
        aria-current={selected || undefined}
        aria-label={`${dot ? '새 결과 ' : ''}${name} ${badge?.text ?? ''}`.trim()}
        data-gen-chip=""
        onClick={onSelect}
        className={cn(
          'flex h-full min-w-0 items-center gap-1.5 rounded-l-button pl-3 text-label hover:text-foreground',
          !onRemove && !onRename && 'rounded-r-button pr-3',
        )}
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
      {onRename && (
        <RenameButton
          look="chip"
          name={name}
          onRename={onRename}
          disabled={disabled}
          // ✕가 뒤에 오면 붙여 둔다 (5차 QA 16번)
          className={onRemove ? CHIP_RENAME_BEFORE_REMOVE : 'rounded-r-button'}
        />
      )}
      {onRemove && (
        <button
          type="button"
          aria-label={`${name} 빼기`}
          onClick={onRemove}
          disabled={disabled}
          className={cn(
            'group grid h-full w-11 shrink-0 items-center rounded-r-button text-muted-foreground hover:text-foreground disabled:opacity-60',
            onRename ? CHIP_REMOVE_AFTER_RENAME : 'justify-items-center',
          )}
        >
          <span className="grid size-8 place-items-center rounded-full group-hover:bg-accent">
            <X className="size-4" aria-hidden="true" />
          </span>
        </button>
      )}
    </li>
  );
}
