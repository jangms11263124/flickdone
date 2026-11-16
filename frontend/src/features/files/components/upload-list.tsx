'use client';

import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { refocusWithin } from '@/lib/focus';
import { MiddleTruncate } from '@/components/ui/middle-truncate';
import { cn } from '@/lib/utils';
import { formatFileSize } from '../utils/model-file';
import type { UploadItem } from '../utils/upload-items';

type UploadListProps = {
  items: UploadItem[];
  onRetry: (key: string) => void;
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
  onRemove,
  disabled,
}: Readonly<
  Pick<UploadListProps, 'onRetry' | 'onRemove'> & {
    item: UploadItem;
    disabled: boolean;
  }
>) {
  const percent = Math.round(item.progress * 100);
  const problem = item.status === 'rejected' || item.status === 'failed';
  const message = item.message ?? STATUS_TEXT[item.status];
  const retry = item.status === 'failed';

  return (
    <li
      data-status={item.status}
      className={cn(
        'grid gap-2 rounded-card border border-border bg-card p-4',
        problem && 'border-danger',
      )}
    >
      {/* 윗줄: 파일 정보와 빼기. 빼기는 보조 행동이라 평소에는 아이콘만 보인다 */}
      <div className="flex items-start gap-3">
        <div className="grid min-w-0 flex-1 gap-0.5">
          <p className="min-w-0 font-filename text-label font-semibold">
            <MiddleTruncate text={item.name} />
            {/* 화면에는 배지를 두지 않고(문구가 없으면 끝난 것), 화면 읽기에만 끝났다고 알린다 */}
            {item.status === 'done' && <span className="sr-only"> 올림</span>}
          </p>
          <p className="text-caption text-muted-foreground">
            {formatFileSize(item.sizeBytes)}
          </p>
        </div>
        {/* 파일 이름 줄 가운데에 맞추고, X 원의 중심을 아랫줄 다시 시도의 오른쪽 반원 중심에 맞춘다(32px 원 · 36px 버튼이라 2px).
            꺼지면 quiet 버튼 규칙대로 원 없이 흐리게만 보인다 */}
        <Button
          variant="quiet"
          size="icon-sm"
          aria-label={`${item.name} 빼기`}
          onClick={(event) => {
            // 줄이 사라지므로 다음 줄(없으면 목록 뒤)의 누를 곳으로 포커스를 옮긴다 (docs/ui-rules.md 10.2)
            const row = event.currentTarget.closest('li');
            const list = row?.parentElement;
            onRemove(item.key);
            if (!row || !list) return;
            // 다음 줄이 있으면 목록 안에서, 마지막 줄이면 목록 뒤에서 찾는다
            if (row.nextElementSibling)
              refocusWithin(list, row.previousElementSibling);
            else if (list.parentElement)
              refocusWithin(list.parentElement, list);
          }}
          disabled={disabled}
          className="-mt-1.5 mr-0.5 focus-visible:bg-accent"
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

      {/* 아랫줄: 문구 바로 옆에 다시 시도를 둔다. 좁으면 문구는 줄을 바꾸고, 그래도 모자라면 버튼만 아래로 내린다 */}
      <div
        className={cn(
          'flex flex-wrap items-center gap-x-3 gap-y-2',
          !message && !retry && 'hidden',
        )}
      >
        {/* 02는 장식 아이콘을 쓰지 않는다. 문제는 색과 함께 문구로 알린다 (docs/screens.md 5장 19번).
            두 문장이어도 한 줄로 이어 쓴다 (S15P31D110-238 민석 결정) */}
        {/* 바로 거절된 파일은 줄이 문구와 함께 생겨 live 영역으로는 읽히지 않아 alert로 둔다 (docs/ui-rules.md 10.4) */}
        <p
          role={problem ? 'alert' : undefined}
          aria-live="polite"
          className={cn(
            'min-w-0 grow basis-40 text-label text-muted-foreground',
            problem && 'text-danger',
            item.status === 'retrying' && 'text-warning',
          )}
        >
          {message}
        </p>
        {retry && (
          <Button
            variant="soft"
            size="sm"
            className="ml-auto"
            onClick={(event) => {
              // 다시 보내는 동안 버튼이 사라지므로 같은 줄(빼기)로 포커스를 옮긴다 (docs/ui-rules.md 10.2)
              const row = event.currentTarget.closest('li');
              onRetry(item.key);
              if (row) refocusWithin(row);
            }}
            disabled={disabled}
          >
            다시 시도
          </Button>
        )}
      </div>
    </li>
  );
}
