'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { PageHeader } from '@/components/layout/page-header';
import { Badge } from '@/components/ui/badge';
import { buttonVariants } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import {
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';
import { Pagination } from '@/components/ui/pagination';
import { formatKstDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { sampleReviewQueueSource } from '../api/sample-review-queue';
import {
  useReviewResource,
  type ReviewResourceState,
} from '../hooks/use-review-resource';
import type {
  ReviewQueueSource,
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
import {
  ReviewEmpty,
  ReviewLoadError,
  ReviewLoading,
} from './review-queue-states';
import { ReviewTaskSelection, ReviewTotal } from './review-task-selection';
import { ReviewTaskStatusBadge } from './review-task-status';

export function ReviewQueue({
  source = sampleReviewQueueSource,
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
  useEffect(() => {
    // 세로로 쌓이는 화면에서는 선택한 상세가 긴 목록 아래에 가려지지 않게 한다.
    if (taskId && globalThis.matchMedia?.('(max-width: 1279px)').matches) {
      detailRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
  }, [taskId]);

  return (
    <>
      <PageHeader
        title="견적 검토"
        meta={
          list.state.status === 'ready'
            ? `${list.state.data.total}건 · 먼저 접수된 순`
            : '먼저 접수된 순'
        }
        actions={<Badge icon={null}>샘플 데이터</Badge>}
      />
      <div className="grid gap-6 p-4 md:p-8">
        <p className="text-label text-muted-foreground">
          샘플 견적의 검토 목록과 상세를 확인할 수 있어요.
        </p>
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
        <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1.2fr)_minmax(20rem,1fr)]">
          <section aria-label="검토 목록" className="grid min-w-0 gap-4">
            <ReviewListResults
              state={list.state}
              retry={list.reload}
              query={query}
              taskId={taskId}
            />
          </section>
          <section
            ref={detailRef}
            aria-labelledby="review-detail-title"
            className="min-w-0 scroll-mt-4 rounded-card border border-border bg-card xl:sticky xl:top-6"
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
            <ReviewTaskSelection state={detail.state} retry={detail.reload} />
          </section>
        </div>
      </div>
    </>
  );
}

function ReviewListResults({
  state,
  retry,
  query,
  taskId,
}: {
  state: ReviewResourceState<ReviewTaskPage>;
  retry: () => void;
  query: ReviewTaskQuery;
  taskId: string | null;
}) {
  if (state.status === 'loading')
    return <ReviewLoading label="검토 목록을 불러오는 중이에요" />;
  if (state.status === 'error')
    return (
      <ReviewLoadError message="검토 목록을 불러오지 못했어요" retry={retry} />
    );
  if (state.status !== 'ready') return null;
  const { items, page, size, total } = state.data;
  const outOfRange = items.length === 0 && total > 0 && query.page > 1;
  return (
    <>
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
        <div className="overflow-x-auto rounded-card border border-border bg-card">
          <table className="w-full min-w-3xl border-collapse text-left text-label">
            <caption className="sr-only">견적 검토 목록</caption>
            <thead className="bg-secondary text-caption text-muted-foreground">
              <tr>
                {[
                  '견적번호 / 상태',
                  '검토 사유 / 대상',
                  '합계 (공급가)',
                  '접수일 / 예상 회신',
                ].map((label) => (
                  <th
                    key={label}
                    scope="col"
                    className={cn(
                      'px-4 py-3 font-semibold',
                      label === '합계 (공급가)' && 'text-right',
                    )}
                  >
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {items.map((task) => (
                <tr
                  key={task.taskId}
                  className={cn(
                    'border-t border-border align-top transition-colors hover:bg-secondary',
                    task.taskId === taskId && 'bg-primary/10',
                  )}
                >
                  <th scope="row" className="px-4 py-4 text-left font-normal">
                    <Link
                      href={reviewQueueHref(query, task.taskId)}
                      scroll={false}
                      aria-current={task.taskId === taskId ? 'true' : undefined}
                      className="inline-flex min-h-11 items-center font-mono font-bold whitespace-nowrap underline underline-offset-4 hover:text-primary"
                    >
                      {task.quoteNo}
                    </Link>
                    <div>
                      <ReviewTaskStatusBadge status={task.status} />
                    </div>
                  </th>
                  <td className="max-w-64 px-4 py-4">
                    <ul className="grid gap-1">
                      {task.reasonCodes.map((code) => (
                        <li key={code} title={code} className="wrap-anywhere">
                          {reviewReasonLabel(code)}
                        </li>
                      ))}
                    </ul>
                    <p className="mt-2 text-caption text-muted-foreground">
                      {task.reviewItemNos.length > 0
                        ? `품목 ${task.reviewItemNos.join(', ')}`
                        : '견적 전체'}
                    </p>
                  </td>
                  <td className="px-4 py-4 text-right whitespace-nowrap">
                    <ReviewTotal amount={task.total} />
                  </td>
                  <td className="px-4 py-4 whitespace-nowrap tabular-nums">
                    <p>{formatKstDateTime(task.createdAt)}</p>
                    <p className="mt-2 text-caption text-muted-foreground">
                      회신 ·{' '}
                      {task.expectedReplyAt
                        ? formatKstDateTime(task.expectedReplyAt)
                        : '미정'}
                    </p>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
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
