'use client';

import { useRef, useState } from 'react';
import { CircleCheck, TriangleAlert } from 'lucide-react';
import { formatKstDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import type {
  ReviewQueueSource,
  ReviewResolution,
  ReviewTaskDetail,
} from '../types';
import {
  reviewResolveFailure,
  type ReviewResolveAction,
  type ReviewResolveFailure,
} from '../utils/review-resolve-error';
import { ReviewActions } from './review-actions';
import { ReviewAdjustDialog } from './review-adjust-dialog';
import {
  ReviewResolveDialog,
  type ReviewResolveForm,
} from './review-resolve-dialog';

type Notice = { tone: 'success' | 'warning'; text: string };

function successText(action: ReviewResolveAction, result: ReviewResolution) {
  if (action === 'reject') return '반려했어요. 견적이 반려 처리됐어요.';
  const done = action === 'adjust' ? '조정했어요' : '승인했어요';
  const { expiresAt } = result.quote;
  return expiresAt
    ? `${done}. 견적 유효기간이 새로 시작돼 ${formatKstDateTime(expiresAt)}까지예요.`
    : `${done}. 견적 유효기간이 새로 시작됐어요.`;
}

/**
 * 승인·반려·품목 조정을 실제로 처리한다: 대화상자를 열고, API를 부르고, 결과를 알린다.
 * - 요청 중에는 대화상자가 닫히지 않고 버튼이 잠겨 같은 건을 두 번 보내지 않는다.
 * - 성공하거나 다른 운영자가 먼저 처리했으면(409) 대화상자를 닫고 안내를 남긴 뒤 `onResolved`로 목록·상세를 다시 조회한다.
 * - 가격·파일·재질이 서버 판단과 달랐던 실패도 다시 조회해 승인 불가 사유를 최신으로 맞춘다. 입력은 그대로 둬 다시 시도하게 한다.
 * - 네트워크 오류는 서버에 닿았는지 모르므로 다시 조회해 처리 여부를 확인한다(GET이라 부작용이 없고, 실패해도 앞 화면을 둔 채 stale로만 알린다).
 *   처리된 것으로 확인되면 열려 있던 대화상자를 닫고 안내해, 운영자가 새로고침하지 않아도 되게 한다.
 * 검토 건이 바뀌면 부모가 key로 새로 만들어 입력·안내를 비운다.
 */
export function ReviewProcessing({
  task,
  detailRefreshing,
  source,
  onResolved,
  className,
}: {
  task: Pick<ReviewTaskDetail, 'taskId' | 'status' | 'items' | 'reasons'> & {
    quote: Pick<ReviewTaskDetail['quote'], 'quoteNo'>;
  };
  detailRefreshing?: boolean;
  /** 없으면 처리 버튼은 누를 수 없다 */
  source?: Pick<ReviewQueueSource, 'approve' | 'reject' | 'adjust'>;
  /** 처리 결과가 서버와 맞춰졌을 때 화면을 다시 조회한다 */
  onResolved: () => void;
  className?: string;
}) {
  const [action, setAction] = useState<ReviewResolveAction | null>(null);
  const [pending, setPending] = useState(false);
  // 서버가 거절한 이유. 조정은 거절된 품목 번호와 정책 변경 여부도 함께 담는다
  const [failure, setFailure] = useState<ReviewResolveFailure | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  // 버튼 잠금은 다음 렌더 뒤에 적용되므로 빠른 두 번 제출은 ref로 먼저 막는다
  const inFlight = useRef(false);

  const open = (next: ReviewResolveAction) => {
    setFailure(null);
    setNotice(null);
    setAction(next);
  };

  // 다시 조회한 결과 이미 처리된 건이면(요청이 실제로 처리됐거나 다른 운영자가 처리) 대화상자를 닫고 알린다.
  // 요청 중에는 응답(성공·409)이 안내를 정하므로 끝난 뒤에 본다.
  if (action !== null && !pending && task.status !== 'OPEN') {
    setAction(null);
    setNotice({
      tone: 'warning',
      text: '이미 처리된 검토 건이에요. 최신 상태를 불러왔어요.',
    });
  }

  const run = async (
    call: (
      api: Pick<ReviewQueueSource, 'approve' | 'reject' | 'adjust'>,
    ) => Promise<ReviewResolution>,
  ) => {
    if (!source || !action || inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setFailure(null);
    try {
      const result = await call(source);
      setAction(null);
      setNotice({ tone: 'success', text: successText(action, result) });
      onResolved();
    } catch (caught) {
      const reason = reviewResolveFailure(caught, action);
      if (reason.alreadyResolved) {
        setAction(null);
        setNotice({ tone: 'warning', text: reason.message });
        onResolved();
      } else {
        setFailure(reason);
        if (reason.outdated) onResolved();
      }
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  };

  const submitForm = (form: ReviewResolveForm) =>
    void run((api) =>
      action === 'approve'
        ? api.approve(task.taskId, form)
        : api.reject(task.taskId, {
            reason: form.reason ?? '',
            ...(form.note !== undefined && { note: form.note }),
          }),
    );

  return (
    <div className={cn('border-t border-border bg-card', className)}>
      {notice && (
        <p
          role="status"
          className={cn(
            'flex items-start gap-2 px-4 pt-3 text-label md:px-6',
            notice.tone === 'success' ? 'text-success' : 'text-warning',
          )}
        >
          {notice.tone === 'success' ? (
            <CircleCheck
              className="mt-0.5 size-4 shrink-0"
              aria-hidden="true"
            />
          ) : (
            <TriangleAlert
              className="mt-0.5 size-4 shrink-0"
              aria-hidden="true"
            />
          )}
          {notice.text}
        </p>
      )}
      <ReviewActions
        task={task}
        onApprove={source ? () => open('approve') : undefined}
        onAdjust={source ? () => open('adjust') : undefined}
        onReject={source ? () => open('reject') : undefined}
        className="border-t-0"
      />
      <ReviewResolveDialog
        action={action === 'adjust' ? null : action}
        quoteNo={task.quote.quoteNo}
        pending={pending}
        error={failure?.message ?? null}
        onOpenChange={(next) => {
          if (!next) setAction(null);
        }}
        onSubmit={submitForm}
      />
      <ReviewAdjustDialog
        open={action === 'adjust'}
        task={task}
        detailRefreshing={detailRefreshing}
        pending={pending}
        failure={failure}
        onOpenChange={(next) => {
          if (!next) setAction(null);
        }}
        onSubmit={(request) =>
          void run((api) => api.adjust(task.taskId, request))
        }
      />
    </div>
  );
}
