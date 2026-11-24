import { DfmBadge, QuoteStatusBadge } from '@/components/status/status-badge';
import { Money } from '@/components/ui/amount';
import { formatKstDateTime } from '@/lib/format';
import type { ReviewResourceState } from '../hooks/use-review-resource';
import type { ReviewQueueSource, ReviewTaskDetail } from '../types';
import { revisionAuthorLabel } from '../utils/review-labels';
import { reviewReasonLabel } from '../utils/review-queue-url';
import { ReviewAiCalls } from './review-ai-calls';
import { DetailValue } from './review-detail-value';
import { ReviewItemCard } from './review-item-card';
import { ReviewProcessing } from './review-processing';
import {
  ReviewEmpty,
  ReviewLoadError,
  ReviewLoading,
  ReviewStaleNotice,
} from './review-queue-states';
import { ReviewSpecFile } from './review-spec-file';
import { ReviewTaskStatusBadge } from './review-task-status';

export function ReviewTaskSelection({
  state,
  retry,
  refresh,
  clearHref,
  source,
  onResolved = () => {},
}: Readonly<{
  state: ReviewResourceState<ReviewTaskDetail>;
  /** 오류 뒤 다시 불러오기(로딩 표시부터) */
  retry: () => void;
  /** 화면을 그대로 둔 채 다시 조회 */
  refresh: () => void;
  /** 선택을 해제하는 주소. 없는 검토 건(404)에서 목록으로 돌아가는 데 쓴다 */
  clearHref: string;
  /** 승인·반려·조정과 파일 재분석을 처리하는 경계 */
  source?: Pick<
    ReviewQueueSource,
    'approve' | 'reject' | 'adjust' | 'reanalyze'
  >;
  /** 처리 결과가 서버와 맞춰져 목록·상세를 다시 조회해야 할 때 */
  onResolved?: () => void;
}>) {
  if (state.status === 'idle')
    return (
      <ReviewEmpty
        title="검토할 견적을 선택해주세요"
        description="목록에서 견적번호를 누르면 해당 검토 건을 확인할 수 있어요."
      />
    );
  if (state.status === 'loading')
    return <ReviewLoading label="검토 상세를 불러오는 중이에요" />;
  if (state.status === 'error')
    return (
      <ReviewLoadError
        message="검토 상세를 불러오지 못했어요"
        kind={state.kind}
        retry={retry}
        clearHref={clearHref}
      />
    );
  const task = state.data;
  const specFile = task.quote.specFile;
  return (
    <div>
      <div className="grid gap-6 p-4 md:p-6">
        {state.stale && (
          <ReviewStaleNotice retry={refresh} refreshing={state.refreshing} />
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-mono text-title font-bold wrap-anywhere">
            {task.quote.quoteNo}
          </h3>
          <ReviewTaskStatusBadge status={task.status} />
        </div>
        <dl className="grid gap-3 text-label">
          <DetailValue label="견적 상태">
            <QuoteStatusBadge status={task.quote.status} audience="operator" />
          </DetailValue>
          <DetailValue label="대상 리비전">
            {task.revision.revisionNo}차 ·{' '}
            {revisionAuthorLabel(task.revision.createdByType)}
          </DetailValue>
          <DetailValue label="고객">
            {task.quote.customer
              ? (task.quote.customer.name ?? '이름 미등록')
              : '비회원'}
          </DetailValue>
          {task.quote.customer && (
            <DetailValue label="이메일">
              {task.quote.customer.email}
            </DetailValue>
          )}
          <DetailValue label="접수일">
            {formatKstDateTime(task.createdAt)}
          </DetailValue>
          <DetailValue label="예상 회신">
            {task.expectedReplyAt
              ? formatKstDateTime(task.expectedReplyAt)
              : '미정'}
          </DetailValue>
          <DetailValue label="희망 납기">
            {task.revision.requestedDueDate ?? '지정하지 않음'}
          </DetailValue>
        </dl>
        <section
          aria-label="선택한 검토 사유"
          className="grid gap-3 border-t border-border pt-5"
        >
          <h3 className="text-body font-bold">검토 사유</h3>
          {task.reasons.length === 0 ? (
            <p className="text-label text-muted-foreground">
              등록된 검토 사유가 없어요.
            </p>
          ) : (
            <ul className="grid gap-3">
              {task.reasons.map((reason, index) => (
                <li
                  key={`${reason.code}-${reason.itemNo}-${index}`}
                  className="grid gap-1 rounded-field bg-secondary p-3 text-label"
                >
                  <p className="font-semibold">
                    {reviewReasonLabel(reason.code)} ·{' '}
                    {reason.itemNo === undefined
                      ? '견적 전체'
                      : `품목 ${reason.itemNo}`}
                  </p>
                  <p className="font-mono text-caption text-muted-foreground wrap-anywhere">
                    {reason.code}
                  </p>
                  {reason.detail && (
                    <p className="whitespace-pre-wrap wrap-anywhere">
                      {reason.detail}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
        <section
          aria-label="고객 요청"
          className="grid gap-2 border-t border-border pt-5 text-label"
        >
          <h3 className="text-body font-bold">고객 요청</h3>
          <p className="whitespace-pre-wrap wrap-anywhere">
            {task.quote.requestText ?? '요청 글 없음'}
          </p>
          {task.quote.customerNote && (
            <p className="whitespace-pre-wrap wrap-anywhere">
              {task.quote.customerNote}
            </p>
          )}
          <ReviewSpecFile
            key={`${task.taskId}:${specFile?.fileId ?? ''}:${specFile?.deleted ?? false}`}
            file={specFile}
          />
        </section>
        <section
          aria-label="선택한 견적 품목"
          className="grid gap-3 border-t border-border pt-5"
        >
          <h3 className="text-body font-bold">
            견적 품목 · {task.items.length}개
          </h3>
          {task.items.length === 0 && (
            <p className="text-label text-muted-foreground">
              품목 정보가 없어요.
            </p>
          )}
          <ul className="grid gap-3">
            {task.items.map((item) => (
              <ReviewItemCard
                key={`${task.taskId}:${item.itemNo}:${item.file.fileId}`}
                item={item}
                reanalyze={
                  task.status === 'OPEN' ? source?.reanalyze : undefined
                }
                refresh={refresh}
                wallUncertain={task.reasons.some(
                  (reason) =>
                    reason.code === 'MIN_WALL_UNCERTAIN' &&
                    reason.itemNo === item.itemNo,
                )}
              />
            ))}
          </ul>
        </section>
        <section
          aria-label="견적 합계"
          className="rounded-field bg-secondary p-4 text-label"
        >
          <dl className="grid gap-3">
            <DetailValue label="품목 합계">
              <ReviewTotal amount={task.summary.itemsTotal} />
            </DetailValue>
            <DetailValue label="합계 (공급가)">
              <ReviewTotal amount={task.summary.total} />
            </DetailValue>
            <DetailValue label="부가세">
              <ReviewTotal amount={task.summary.vat} />
            </DetailValue>
            <DetailValue label="합계 (VAT 포함)">
              <ReviewTotal amount={task.summary.totalWithVat} />
            </DetailValue>
            <DetailValue label="납기">
              {task.summary.leadTimeBusinessDays === null
                ? '미정'
                : `${task.summary.leadTimeBusinessDays}영업일`}
            </DetailValue>
            <DetailValue label="DFM 종합">
              <DfmBadge verdict={task.summary.dfmVerdict} audience="operator" />
            </DetailValue>
          </dl>
        </section>
        <ReviewAiCalls calls={task.aiCalls} />
        {(task.resolvedAt || task.resolutionNote || task.rejectionReason) && (
          <section
            aria-label="처리 결과"
            className="grid gap-2 border-t border-border pt-5 text-label"
          >
            <h3 className="text-body font-bold">처리 결과</h3>
            {task.resolvedAt && (
              <p>처리일 · {formatKstDateTime(task.resolvedAt)}</p>
            )}
            {task.rejectionReason && (
              <p className="whitespace-pre-wrap text-danger wrap-anywhere">
                반려 사유 · {task.rejectionReason}
              </p>
            )}
            {task.resolutionNote && (
              <p className="whitespace-pre-wrap wrap-anywhere">
                운영자 메모 · {task.resolutionNote}
              </p>
            )}
          </section>
        )}
      </div>
      {/* 상세가 길어도 승인·조정·반려가 늘 보이도록 패널(1280px 미만은 화면) 아래쪽에 고정한다 */}
      <ReviewProcessing
        key={task.taskId}
        task={task}
        detailRefreshing={state.refreshing}
        source={source}
        onResolved={onResolved}
        className="sticky bottom-0 z-10"
      />
    </div>
  );
}

export function ReviewTotal({ amount }: { amount: number | null }) {
  return amount === null ? (
    <span className="text-label text-muted-foreground">검토 후 확정</span>
  ) : (
    <Money amount={amount} />
  );
}
