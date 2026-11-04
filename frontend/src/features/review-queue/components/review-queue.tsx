'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { RefreshCw } from 'lucide-react';
import { PageHeader } from '@/components/layout/page-header';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import {
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';
import { Pagination } from '@/components/ui/pagination';
import { formatKstDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { reviewQueueApi } from '../api/review-queue-api';
import {
  useReviewResource,
  type ReviewResourceState,
} from '../hooks/use-review-resource';
import type {
  ReviewQueueSource,
  ReviewTask,
  ReviewTaskPage,
  ReviewTaskQuery,
} from '../types';
import {
  parseReviewQuery,
  REVIEW_REASONS,
  REVIEW_STATUSES,
  reviewQueueHref,
  reviewReasonLabel,
  selectedReviewTask,
} from '../utils/review-queue-url';
import { formatWaitTime } from '../utils/review-wait-time';
import {
  ReviewEmpty,
  ReviewLoadError,
  ReviewLoading,
  ReviewStaleNotice,
} from './review-queue-states';
import { ReviewTaskSelection, ReviewTotal } from './review-task-selection';
import { ReviewTaskStatusBadge } from './review-task-status';

export function ReviewQueue({
  source = reviewQueueApi,
}: {
  source?: ReviewQueueSource;
}) {
  const params = useSearchParams();
  const router = useRouter();
  const query = parseReviewQuery(params);
  const taskId = selectedReviewTask(params);
  const listKey = reviewQueueHref(query);
  const list = useReviewResource(listKey, (signal) =>
    source.list(query, signal),
  );
  const detail = useReviewResource(taskId, (signal) =>
    source.detail(taskId!, signal),
  );
  const detailRef = useRef<HTMLElement>(null);
  // 다시 조회(refresh)는 ready를 유지하므로 이 값을 바꾸지 않는다. 선택·재시도로 다시 불러올 때만 바뀐다.
  const detailReady = detail.state.status === 'ready';
  useEffect(() => {
    const stacked = globalThis.matchMedia?.('(max-width: 1279px)');
    if (!taskId || !stacked) return;
    if (stacked.matches) {
      // 세로로 쌓이는 화면: 선택한 상세가 긴 목록 아래에 가려지지 않게 선택 즉시 맨 위로 맞춘다.
      if (!detailReady)
        detailRef.current?.scrollIntoView({
          block: 'start',
          behavior: 'smooth',
        });
      return;
    }
    // 나란한 화면: 패널은 필터 아래에서 시작해 처리 영역이 화면 아래에 걸친다. 선택 직후에는 불러오는 중이라
    // 패널이 짧아 다 보이므로, 내용이 채워져 길어진 뒤 가려질 때만 최소한으로 스크롤해 처리 영역까지 보이게 한다.
    if (detailReady)
      detailRef.current?.scrollIntoView({
        block: 'nearest',
        behavior: 'smooth',
      });
  }, [taskId, detailReady]);
  // 목록과 선택한 상세를 함께 다시 조회한다. 앞 화면은 그대로 두고 응답이 오면 바꾼다.
  const refreshing =
    (list.state.status === 'ready' && list.state.refreshing) ||
    (detail.state.status === 'ready' && detail.state.refreshing);
  const refreshAll = () => {
    list.refresh();
    detail.refresh();
  };

  return (
    <>
      <PageHeader
        title="견적 검토"
        meta={
          list.state.status === 'ready'
            ? `${list.state.data.total}건 · 먼저 접수된 순`
            : '먼저 접수된 순'
        }
        actions={
          <Button
            size="sm"
            onClick={refreshAll}
            loading={refreshing}
            loadingText="불러오는 중"
          >
            <RefreshCw aria-hidden="true" />
            새로고침
          </Button>
        }
      />
      <div className="grid gap-6 p-4 md:p-8">
        <form
          aria-label="검토 조회 조건"
          onSubmit={(event) => event.preventDefault()}
          className="flex flex-wrap items-end gap-3"
        >
          <Field label="검토 상태" className="w-full sm:w-44">
            <NativeSelect
              value={query.status}
              onChange={(event) =>
                router.push(
                  reviewQueueHref({
                    ...query,
                    status: parseReviewQuery(
                      new URLSearchParams({ status: event.target.value }),
                    ).status,
                    page: 1,
                  }),
                )
              }
            >
              {REVIEW_STATUSES.map((status) => (
                <NativeSelectOption key={status} value={status}>
                  {status}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field label="검토 사유" className="w-full sm:w-64">
            <NativeSelect
              value={query.reason ?? ''}
              onChange={(event) =>
                router.push(
                  reviewQueueHref({
                    ...query,
                    reason: event.target.value || undefined,
                    page: 1,
                  }),
                )
              }
            >
              <NativeSelectOption value="">전체 사유</NativeSelectOption>
              {Object.entries(REVIEW_REASONS).map(([code, label]) => (
                <NativeSelectOption key={code} value={code}>
                  {label} ({code})
                </NativeSelectOption>
              ))}
              {query.reason && !Object.hasOwn(REVIEW_REASONS, query.reason) && (
                <NativeSelectOption value={query.reason}>
                  {query.reason}
                </NativeSelectOption>
              )}
            </NativeSelect>
          </Field>
          <Link
            href="/ops/reviews"
            className={buttonVariants({ variant: 'quiet' })}
          >
            초기화
          </Link>
        </form>
        {/* 목록은 카드가 읽히는 폭으로 고정하고, 유사 이력·처리 폼이 붙는 상세가 남는 폭을 쓴다 */}
        <div className="grid items-start gap-6 xl:grid-cols-[minmax(18rem,22rem)_minmax(0,1fr)]">
          <section aria-label="검토 목록" className="grid min-w-0 gap-4">
            <ReviewListResults
              state={list.state}
              retry={list.reload}
              refresh={list.refresh}
              query={query}
              taskId={taskId}
            />
          </section>
          <section
            ref={detailRef}
            aria-labelledby="review-detail-title"
            className="min-w-0 scroll-mt-4 rounded-card border border-border bg-card xl:sticky xl:top-6 xl:max-h-[calc(100dvh-3rem)] xl:overflow-y-auto"
          >
            <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3 md:px-6">
              <h2 id="review-detail-title" className="text-body font-bold">
                검토 상세
              </h2>
              {taskId && (
                <Link
                  href={listKey}
                  scroll={false}
                  className="text-label text-muted-foreground underline underline-offset-4"
                >
                  선택 해제
                </Link>
              )}
            </div>
            <ReviewTaskSelection
              state={detail.state}
              retry={detail.reload}
              refresh={detail.refresh}
              clearHref={listKey}
            />
          </section>
        </div>
      </div>
    </>
  );
}

function ReviewListResults({
  state,
  retry,
  refresh,
  query,
  taskId,
}: {
  state: ReviewResourceState<ReviewTaskPage>;
  retry: () => void;
  refresh: () => void;
  query: ReviewTaskQuery;
  taskId: string | null;
}) {
  if (state.status === 'loading')
    return <ReviewLoading label="검토 목록을 불러오는 중이에요" />;
  if (state.status === 'error')
    return (
      <ReviewLoadError
        message="검토 목록을 불러오지 못했어요"
        kind={state.kind}
        retry={retry}
      />
    );
  if (state.status !== 'ready') return null;
  const { items, page, size, total } = state.data;
  const { loadedAt } = state;
  const outOfRange = items.length === 0 && total > 0 && query.page > 1;
  return (
    <>
      {state.stale && (
        <ReviewStaleNotice retry={refresh} refreshing={state.refreshing} />
      )}
      {items.length === 0 ? (
        <div className="rounded-card border border-border bg-card text-center">
          <ReviewEmpty
            title={
              outOfRange
                ? '이 페이지에는 검토 건이 없어요'
                : query.reason
                  ? '조건에 맞는 검토 건이 없어요'
                  : query.status === 'OPEN'
                    ? '검토 대기 건이 없어요'
                    : '해당 상태의 검토 건이 없어요'
            }
            description={
              outOfRange
                ? '첫 페이지에서 다시 확인해주세요.'
                : '다른 상태나 사유로 조회해보세요.'
            }
          />
          <Link
            href={
              outOfRange
                ? reviewQueueHref({ ...query, page: 1 })
                : '/ops/reviews'
            }
            className={cn(buttonVariants(), 'mb-6')}
          >
            {outOfRange ? '첫 페이지로' : '필터 초기화'}
          </Link>
        </div>
      ) : (
        <ul aria-label="견적 검토 목록" className="grid gap-3">
          {items.map((task) => (
            <ReviewTaskCard
              key={task.taskId}
              task={task}
              href={reviewQueueHref(query, task.taskId)}
              selected={task.taskId === taskId}
              now={loadedAt}
            />
          ))}
        </ul>
      )}
      <Pagination
        page={page}
        size={size}
        total={total}
        hrefFor={(number) => reviewQueueHref({ ...query, page: number })}
      />
    </>
  );
}

/** 검토 건 하나. 카드 어디를 눌러도 상세가 선택된다 */
function ReviewTaskCard({
  task,
  href,
  selected,
  now,
}: {
  task: ReviewTask;
  href: string;
  selected: boolean;
  now: number;
}) {
  const wait =
    task.status === 'OPEN' ? formatWaitTime(task.createdAt, now) : null;
  return (
    <li
      className={cn(
        'relative grid gap-3 rounded-card border bg-card p-4 transition-colors hover:bg-secondary focus-within:ring-2 focus-within:ring-ring',
        selected ? 'border-primary bg-primary/10' : 'border-border',
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <Link
          href={href}
          scroll={false}
          aria-current={selected ? 'true' : undefined}
          className="min-w-0 font-mono font-bold tabular-nums underline underline-offset-4 wrap-anywhere after:absolute after:inset-0 after:rounded-card hover:text-primary focus-visible:outline-none"
        >
          {task.quoteNo}
        </Link>
        <ReviewTaskStatusBadge status={task.status} />
      </div>
      <div className="flex items-baseline justify-between gap-3 text-label">
        <p className="text-muted-foreground tabular-nums">
          {wait ? `대기 ${wait}` : `접수 ${formatKstDateTime(task.createdAt)}`}
        </p>
        <p className="font-bold whitespace-nowrap">
          <span className="sr-only">공급가 </span>
          <ReviewTotal amount={task.total} />
        </p>
      </div>
      <ul
        aria-label={`${task.quoteNo} 검토 사유`}
        className="flex flex-wrap gap-1.5"
      >
        {task.reasonCodes.map((code) => (
          <li key={code} className="min-w-0">
            <Badge className="whitespace-normal wrap-anywhere">
              {reviewReasonLabel(code)}
            </Badge>
          </li>
        ))}
      </ul>
      <p className="text-caption text-muted-foreground">
        {task.reviewItemNos.length > 0
          ? `품목 ${task.reviewItemNos.join(', ')}`
          : '견적 전체'}
      </p>
    </li>
  );
}
