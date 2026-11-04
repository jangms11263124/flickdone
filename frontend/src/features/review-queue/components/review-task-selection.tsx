import type { ReactNode } from 'react';
import { DfmBadge, QuoteStatusBadge } from '@/components/status/status-badge';
import { Money, Quantity } from '@/components/ui/amount';
import { formatKstDateTime } from '@/lib/format';
import type { ReviewResourceState } from '../hooks/use-review-resource';
import type { ReviewTaskDetail } from '../types';
import { reviewReasonLabel } from '../utils/review-queue-url';
import {
  ReviewEmpty,
  ReviewLoadError,
  ReviewLoading,
} from './review-queue-states';
import { ReviewTaskStatusBadge } from './review-task-status';

export function ReviewTaskSelection({
  state,
  retry,
}: {
  state: ReviewResourceState<ReviewTaskDetail>;
  retry: () => void;
}) {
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
      <ReviewLoadError message="검토 상세를 불러오지 못했어요" retry={retry} />
    );
  if (state.status !== 'ready') return null;
  const task = state.data;
  return (
    <div className="grid gap-6 p-4 md:p-6">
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
          {task.revision.revisionNo}차
        </DetailValue>
        <DetailValue label="고객">
          {task.quote.customer
            ? (task.quote.customer.name ?? '이름 미등록')
            : '비회원'}
        </DetailValue>
        {task.quote.customer && (
          <DetailValue label="이메일">{task.quote.customer.email}</DetailValue>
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
            <li
              key={item.itemNo}
              className="grid gap-3 rounded-field border border-border p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-label">
                <span className="font-semibold">품목 {item.itemNo}</span>
                <DfmBadge verdict={item.dfm.verdict} audience="operator" />
              </div>
              <p className="font-mono text-label wrap-anywhere">
                {item.file.name ?? '파일명 없음'}
              </p>
              <dl className="grid gap-2 text-label">
                <DetailValue label="재질">
                  {item.options.materialCode ?? '미확정'}
                </DetailValue>
                <DetailValue label="수량">
                  {item.options.quantity === null ? (
                    '미확정'
                  ) : (
                    <Quantity value={item.options.quantity} />
                  )}
                </DetailValue>
                <DetailValue label="품목 합계">
                  {item.price === null ? (
                    '검토 후 확정'
                  ) : (
                    <Money amount={item.price.lineTotal} />
                  )}
                </DetailValue>
                {item.requestedMaterialText && (
                  <DetailValue label="요청 재질">
                    {item.requestedMaterialText}
                  </DetailValue>
                )}
                {item.requestedFinishText && (
                  <DetailValue label="요청 후공정">
                    {item.requestedFinishText}
                  </DetailValue>
                )}
              </dl>
            </li>
          ))}
        </ul>
      </section>
      <dl className="grid gap-3 rounded-field bg-secondary p-4 text-label">
        <DetailValue label="합계 (공급가)">
          <ReviewTotal amount={task.summary.total} />
        </DetailValue>
        <DetailValue label="부가세">
          <ReviewTotal amount={task.summary.vat} />
        </DetailValue>
        <DetailValue label="합계 (VAT 포함)">
          <ReviewTotal amount={task.summary.totalWithVat} />
        </DetailValue>
      </dl>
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
      </section>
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
  );
}

function DetailValue({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-start gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 wrap-anywhere">{children}</dd>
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
