'use client';

import { X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { MiddleTruncate } from '@/components/ui/middle-truncate';
import { Sentences } from '@/components/ui/sentences';
import { cn } from '@/lib/utils';
import { formatFileSize } from '../utils/model-file';
import type { UploadItem } from '../utils/upload-items';

type UploadListProps = {
  items: UploadItem[];
  onRetry: (key: string) => void;
  onRetryNow: (key: string) => void;
  onRemove: (key: string) => void;
  /** 견적을 만드는 중처럼 목록을 바꾸면 안 될 때 */
  disabled?: boolean;
};

const STATUS_TEXT: Partial<Record<UploadItem['status'], string>> = {
  waiting: '차례를 기다리는 중',
  sending: '보내는 중',
  finishing: '저장하는 중',
};

/** 올리는 파일 목록. 상태 문구는 바뀔 때 화면 읽기 프로그램이 읽고, 진행률은 막대로만 알린다 */
export function UploadList({
  items,
  onRetry,
  onRetryNow,
  onRemove,
  disabled = false,
}: Readonly<UploadListProps>) {
  if (items.length === 0) return null;

  return (
    <ul aria-label="올리는 파일" className="grid gap-2">
      {items.map((item) => (
        <UploadRow
          key={item.key}
          item={item}
          onRetry={onRetry}
          onRetryNow={onRetryNow}
          onRemove={onRemove}
          disabled={disabled}
        />
      ))}
    </ul>
  );
}

function UploadRow({
  item,
  onRetry,
  onRetryNow,
  onRemove,
  disabled,
}: Readonly<
  Omit<UploadListProps, 'items' | 'disabled'> & {
    item: UploadItem;
    disabled: boolean;
  }
>) {
  const percent = Math.round(item.progress * 100);
  const problem = item.status === 'rejected' || item.status === 'failed';

  return (
    <li
      data-status={item.status}
      className={cn(
        'grid gap-2 rounded-card border border-border bg-card p-4',
        problem && 'border-danger',
      )}
    >
      <div className="flex items-center gap-3">
        <div className="grid min-w-0 flex-1 gap-0.5">
          <p className="min-w-0 font-mono text-label font-semibold">
            <MiddleTruncate text={item.name} />
          </p>
          <p className="text-caption text-muted-foreground">
            {formatFileSize(item.sizeBytes)}
          </p>
        </div>
        {item.status === 'done' && (
          <Badge tone="muted" icon={null}>
            올림
          </Badge>
        )}
        {item.status === 'retrying' && (
          <Button onClick={() => onRetryNow(item.key)} disabled={disabled}>
            지금 다시
          </Button>
        )}
        {item.status === 'failed' && (
          <Button onClick={() => onRetry(item.key)} disabled={disabled}>
            다시 시도
          </Button>
        )}
        <Button
          variant="quiet"
          size="icon"
          aria-label={`${item.name} 빼기`}
          onClick={() => onRemove(item.key)}
          disabled={disabled}
        >
          <X aria-hidden="true" />
        </Button>
      </div>

      {item.status === 'sending' && (
        <div className="flex items-center gap-3">
          <div
            role="progressbar"
            aria-label={`${item.name} 보내는 중`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            className="h-1.5 flex-1 overflow-hidden rounded-badge bg-secondary"
          >
            <div
              className="h-full bg-primary transition-[width]"
              style={{ width: `${percent}%` }}
            />
          </div>
          <span aria-hidden="true" className="text-caption tabular-nums">
            {percent}%
          </span>
        </div>
      )}

      {/* 02는 장식 아이콘을 쓰지 않는다. 문제는 색과 함께 문구로 알린다 (docs/screens.md 5장 19번) */}
      <p
        aria-live="polite"
        className={cn(
          'text-caption text-muted-foreground empty:hidden',
          problem && 'text-danger',
          item.status === 'retrying' && 'text-warning',
        )}
      >
        {item.message === null ? (
          STATUS_TEXT[item.status]
        ) : (
          <Sentences text={item.message} />
        )}
      </p>
    </li>
  );
}
