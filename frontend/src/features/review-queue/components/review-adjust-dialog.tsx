'use client';

import { useEffect, useEffectEvent, useState, type FormEvent } from 'react';
import { LoaderCircle, TriangleAlert } from 'lucide-react';
import type { Policy } from '@/features/masters/api/masters-api';
import { usePolicy } from '@/features/masters/hooks/use-policy';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Textarea } from '@/components/ui/textarea';
import type { ReviewAdjustInput, ReviewTaskDetail } from '../types';
import {
  adjustItemKind,
  buildAdjustRequest,
  changedFields,
  initialAdjustForm,
  validateAdjust,
  type AdjustFormInput,
  type AdjustItemForm,
} from '../utils/adjust-form';
import type { ReviewResolveFailure } from '../utils/review-resolve-error';
import { ReviewAdjustItem } from './review-adjust-item';

type Task = Pick<ReviewTaskDetail, 'items' | 'reasons'> & {
  quote: Pick<ReviewTaskDetail['quote'], 'quoteNo'>;
};

type Props = {
  open: boolean;
  task: Task;
  /** 요청 중이면 닫기·중복 제출을 막는다 */
  pending: boolean;
  detailRefreshing?: boolean;
  /** 서버가 거절한 이유. 품목 번호와 정책 변경 여부를 함께 담는다 */
  failure: ReviewResolveFailure | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (request: ReviewAdjustInput) => void;
};

/**
 * 품목 조정 대화상자(docs/api.md 6장 adjust). 열 때마다 최신 정책(GET /admin/policy)을 받아
 * 활성 재질·허용 후공정·지원 두께만 고르게 한다. 요청 중에는 닫히지 않고, 닫으면 입력은 사라진다.
 */
export function ReviewAdjustDialog({
  open,
  task,
  pending,
  detailRefreshing,
  failure,
  onOpenChange,
  onSubmit,
}: Props) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
    >
      <DialogContent size="wide">
        {open && (
          <AdjustPanel
            task={task}
            pending={pending}
            detailRefreshing={detailRefreshing}
            failure={failure}
            onSubmit={onSubmit}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function AdjustPanel({
  task,
  pending,
  detailRefreshing,
  failure,
  onSubmit,
}: Readonly<
  Pick<Props, 'task' | 'pending' | 'detailRefreshing' | 'failure' | 'onSubmit'>
>) {
  const { state, reload } = usePolicy();
  // 정책을 다시 받는 동안에도 입력 화면과 입력값을 지키려고 마지막으로 받은 정책을 둔다
  const [policy, setPolicy] = useState<Policy | null>(null);
  if (state.status === 'ready' && state.policy !== policy) {
    setPolicy(state.policy);
  }
  const reloadPolicy = useEffectEvent(reload);
  useEffect(() => {
    // 서버가 정책 때문에 거절했으면 그 사이 정책이 바뀐 것이라 최신 정책을 다시 받는다
    if (failure?.policyStale) reloadPolicy();
  }, [failure]);

  return (
    <>
      <DialogHeader showCloseButton={false}>
        <DialogTitle>품목을 조정할까요?</DialogTitle>
        <DialogDescription>
          견적 <span className="font-mono">{task.quote.quoteNo}</span> · 바꾼
          내용으로 새 리비전이 만들어지고 견적이 고객에게 도착해요. 조정 사유는
          고객 조정 메일에 들어가요. 조정한 뒤에는 이 화면에서 되돌릴 수 없어요.
        </DialogDescription>
      </DialogHeader>
      {policy ? (
        <AdjustForm
          task={task}
          policy={policy}
          policyState={state.status}
          reloadPolicy={reload}
          pending={pending}
          detailRefreshing={detailRefreshing}
          failure={failure}
          onSubmit={onSubmit}
        />
      ) : (
        <PolicyUnavailable
          loading={state.status === 'loading'}
          reload={reload}
        />
      )}
    </>
  );
}

function PolicyUnavailable({
  loading,
  reload,
}: Readonly<{ loading: boolean; reload: () => void }>) {
  return (
    <>
      <DialogBody className="py-6">
        {loading ? (
          <p
            role="status"
            className="flex items-center justify-center gap-2 text-label text-muted-foreground"
          >
            <LoaderCircle className="size-5 animate-spin" aria-hidden="true" />
            선택할 수 있는 재질·후공정을 불러오는 중이에요
          </p>
        ) : (
          <div className="grid justify-items-center gap-3 text-center">
            <p
              role="alert"
              className="flex items-center gap-2 text-body text-danger"
            >
              <TriangleAlert className="size-5 shrink-0" aria-hidden="true" />
              재질·후공정 정책을 불러오지 못했어요
            </p>
            <Button onClick={reload}>다시 불러오기</Button>
          </div>
        )}
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button>닫기</Button>
        </DialogClose>
      </DialogFooter>
    </>
  );
}

function AdjustForm({
  task,
  policy,
  policyState,
  reloadPolicy,
  pending,
  detailRefreshing,
  failure,
  onSubmit,
}: Readonly<
  Pick<Props, 'task' | 'pending' | 'detailRefreshing' | 'failure' | 'onSubmit'> & {
    policy: Policy;
    /** 최신 정책을 받는 중(loading)이거나 받지 못했는지(error) */
    policyState: 'loading' | 'error' | 'ready';
    reloadPolicy: () => void;
  }
>) {
  // 분석 상태가 바뀌면 기본값을 갱신하고 운영자가 직접 편집한 값만 유지한다.
  const [edits, setEdits] = useState<Record<number, Partial<AdjustItemForm>>>({});
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  // 제출을 한 번 시도한 뒤부터 오류를 보인다. 그 뒤에는 고칠 때마다 바로 갱신된다
  const [showErrors, setShowErrors] = useState(false);

  const inputs: AdjustFormInput[] = task.items.map((item) => {
    const kind = adjustItemKind(item, task.reasons);
    const initial = initialAdjustForm(item, policy, kind);
    return {
      itemNo: item.itemNo,
      form: { ...initial, ...edits[item.itemNo] },
      initial,
      kind,
      analysisUpdateAvailable: item.analysisUpdateAvailable,
    };
  });
  const analyzing = task.items
    .filter((item) => item.adjustmentMode === 'ANALYZING')
    .map((item) => item.itemNo);
  const waiting = detailRefreshing || analyzing.length > 0;
  const hasAnalysisUpdate = inputs.some(
    ({ analysisUpdateAvailable }) => analysisUpdateAvailable,
  );
  const validation = validateAdjust(inputs, reason, note, policy);
  const rejected = new Set(failure?.itemNos ?? []);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || waiting) return;
    setShowErrors(true);
    if (!validation.valid) {
      // 첫 오류 입력으로 포커스를 옮긴다 (Field 계약). 오류가 DOM에 그려진 뒤여야 찾을 수 있다
      const form = event.currentTarget;
      requestAnimationFrame(() =>
        form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(),
      );
      return;
    }
    onSubmit(buildAdjustRequest(inputs, reason, note));
  };

  return (
    <form onSubmit={submit} noValidate className="flex min-h-0 flex-col">
      <DialogBody className="grid gap-4 py-3">
        {waiting && (
          <p role="status" className="text-label text-muted-foreground">
            {detailRefreshing
              ? '최신 분석 상태를 확인하고 있어요.'
              : `품목 ${analyzing.join(', ')}의 분석이 끝나면 조정할 수 있어요.`}
          </p>
        )}
        {!waiting && hasAnalysisUpdate && (
          <p role="status" className="text-label text-muted-foreground">
            새 분석 결과를 반영할 수 있어요. 필요한 입력을 확인하고
            조정해주세요.
          </p>
        )}
        {policyState === 'loading' && (
          <p role="status" className="text-label text-muted-foreground">
            최신 정책을 다시 불러오는 중이에요.
          </p>
        )}
        {policyState === 'error' && (
          <p
            role="status"
            className="flex flex-wrap items-center gap-2 rounded-field bg-warning-bg px-3 py-2 text-label text-warning"
          >
            <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
            최신 정책을 확인하지 못했어요. 아래 선택지는 이전에 불러온 정책
            기준이에요.
            <Button size="sm" variant="secondary" onClick={reloadPolicy}>
              다시 확인
            </Button>
          </p>
        )}
        <ul aria-label="조정할 품목" className="grid gap-3">
          {task.items.map((item, index) => {
            const { form, initial, kind } = inputs[index];
            return (
              <ReviewAdjustItem
                key={item.itemNo}
                item={item}
                policy={policy}
                form={form}
                initial={initial}
                kind={kind}
                errors={showErrors ? (validation.items[item.itemNo] ?? {}) : {}}
                serverRejected={rejected.has(item.itemNo)}
                disabled={pending}
                onChange={(next) => {
                  const patch = Object.fromEntries(
                    changedFields(next, initial).map((field) => [
                      field,
                      next[field],
                    ]),
                  );
                  setEdits((current) => ({ ...current, [item.itemNo]: patch }));
                }}
                onReset={() =>
                  setEdits((current) => ({ ...current, [item.itemNo]: {} }))
                }
              />
            );
          })}
        </ul>
        <Field
          label="조정 사유 (필수)"
          error={showErrors ? validation.reason : null}
          description="고객에게 조정 메일로 전달돼요. 고객이 이해할 수 있게 적어주세요."
        >
          <Textarea
            name="reason"
            value={reason}
            disabled={pending}
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
        <Field
          label="운영자 메모 (선택)"
          error={showErrors ? validation.note : null}
          description="운영자만 보는 메모예요. 고객에게는 보이지 않아요."
        >
          <Textarea
            name="note"
            value={note}
            disabled={pending}
            onChange={(event) => setNote(event.target.value)}
          />
        </Field>
        {showErrors && validation.unchanged && (
          <p role="alert" className="text-label text-danger">
            변경한 내용이 없어요. 바꿀 품목의 옵션이나 단가를 수정해주세요.
          </p>
        )}
        {failure && (
          <p role="alert" className="text-label text-danger">
            {failure.message}
          </p>
        )}
      </DialogBody>
      <DialogFooter divider>
        <DialogClose asChild>
          <Button disabled={pending}>취소</Button>
        </DialogClose>
        <Button
          type="submit"
          variant="primary"
          disabled={waiting}
          loading={pending}
          loadingText="조정하는 중"
        >
          조정하기
        </Button>
      </DialogFooter>
    </form>
  );
}
