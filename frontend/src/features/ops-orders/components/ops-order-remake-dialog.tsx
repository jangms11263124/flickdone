'use client';

import { useId, useState, type FormEvent } from 'react';
import { Money } from '@/components/ui/amount';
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
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { orderStatusName } from '@/components/status/status-display';
import type { OrderDetail } from '@/features/orders/api/order-detail-api';
import { acknowledgedRuleText } from '@/features/orders/utils/order-detail';
import type { OpsRemake } from '../api/order-status-api';
import type {
  RemakeField,
  StatusChangeFailure,
} from '../utils/status-transition-error';
import {
  selectedItemsTotal,
  validateRemake,
  type RemakeErrors,
  type RemakeFault,
} from '../utils/remake-form';

type Props = {
  open: boolean;
  order: Pick<OrderDetail, 'orderNo' | 'status' | 'items'>;
  /** 요청 중이면 닫기 · 중복 제출을 막는다 */
  pending: boolean;
  /** 서버가 거절한 이유. 입력 검증 오류와 별개로 대화상자 안에 보인다 */
  failure: StatusChangeFailure | null;
  onOpenChange: (open: boolean) => void;
  /** 닫힐 때 포커스를 어디로 돌릴지. 안 주면 연 버튼으로 돌아가고, 처리 결과 안내가 있으면 거기로 옮긴다(focusOutcomeOnClose) */
  onCloseAutoFocus?: (event: Event) => void;
  onSubmit: (body: OpsRemake) => void;
};

const FAULTS: { value: RemakeFault; label: string; hint: string }[] = [
  {
    value: 'COMPANY',
    label: '회사 귀책',
    hint: '추가 청구 없이 제작 대기로 돌아가 바로 다시 출력할 수 있어요.',
  },
  {
    value: 'CUSTOMER',
    label: '고객 귀책',
    hint: '추가 청구와 새 예상 납기를 고객에게 알려요. 입금이 확인된 뒤에 다시 출력할 수 있어요.',
  },
];

const statusText = (status: OrderDetail['status']) =>
  `${orderStatusName(status)}(${status})`;

/**
 * 재제작 되돌림 대화상자 (제작 중 · 제작 완료 → 제작 대기, POST /orders/{orderNo}/status-events).
 * 사유 · 귀책 · 재제작할 품목(기본 전 품목)을 받고, 고객 귀책이면 추가 청구 공급가를 선택으로 받는다.
 * 품목마다 DFM 경고 동의를 보여 준다: 그 경고가 실패 원인이면 고객 귀책이다(서버는 강제하지 않는다).
 * 입력은 열 때마다 새로 채워지고, 요청 중에는 닫히지 않아 결과를 놓치지 않는다. 실패하면 입력을 둔 채 이유를 보여 준다.
 */
export function OpsOrderRemakeDialog({
  open,
  onOpenChange,
  onCloseAutoFocus,
  pending,
  ...form
}: Readonly<Props>) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
    >
      <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
        {open && <RemakeForm pending={pending} {...form} />}
      </DialogContent>
    </Dialog>
  );
}

function RemakeForm({
  order,
  pending,
  failure,
  onSubmit,
}: Readonly<Omit<Props, 'open' | 'onOpenChange' | 'onCloseAutoFocus'>>) {
  const formId = useId();
  const itemsErrorId = useId();
  const faultErrorId = useId();
  const allItemNos = order.items.map((item) => item.itemNo);
  const [reason, setReason] = useState('');
  const [fault, setFault] = useState<RemakeFault | ''>('');
  const [selected, setSelected] = useState<readonly string[]>(allItemNos);
  const [charge, setCharge] = useState('');
  const [errors, setErrors] = useState<RemakeErrors>({});

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const result = validateRemake({
      reason,
      fault,
      allItemNos,
      selectedItemNos: selected,
      charge,
    });
    if (!result.ok) {
      setErrors(result.errors);
      // 첫 오류 입력으로 포커스를 옮긴다 (Field 계약)
      const first = (
        [
          ['reason', 'reason'],
          ['fault', 'fault'],
          ['items', 'itemNo'],
          ['charge', 'charge'],
        ] as const
      ).find(([error]) => result.errors[error]);
      if (first) {
        event.currentTarget
          .querySelector<HTMLInputElement>(`[name="${first[1]}"]`)
          ?.focus();
      }
      return;
    }
    setErrors({});
    onSubmit(result.body);
  };

  const toggle = (itemNo: string, checked: boolean) =>
    setSelected((current) =>
      checked
        ? [...current, itemNo]
        : current.filter((value) => value !== itemNo),
    );

  const serverError = (field: RemakeField) =>
    failure?.field === field ? failure.message : undefined;
  const generalError = failure && failure.field === undefined ? failure : null;
  const itemsError = errors.items ?? serverError('itemNos');
  const total = selectedItemsTotal(order.items, selected);

  return (
    <>
      <DialogHeader showCloseButton={false}>
        <DialogTitle>재제작으로 되돌릴까요?</DialogTitle>
        <DialogDescription>
          주문 <span className="font-mono">{order.orderNo}</span> · 주문 상태가{' '}
          {statusText(order.status)}에서 {statusText('QUEUED')}로 돌아가고 고른
          품목의 재제작 횟수가 1 늘어요. 되돌린 뒤에는 다시 출력해야 해요.
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <form
          id={formId}
          onSubmit={submit}
          noValidate
          className="grid gap-4 py-3"
        >
          <Field
            label="되돌림 사유 (필수)"
            error={errors.reason ?? serverError('reason')}
            description="주문 이력에 사유로 남고, 고객이 보는 이력에도 보일 수 있어요."
          >
            <Textarea
              name="reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              disabled={pending}
            />
          </Field>

          <fieldset
            className="grid gap-2"
            aria-describedby={
              errors.fault || serverError('fault') ? faultErrorId : undefined
            }
          >
            <legend className="mb-2 text-label font-semibold">
              귀책 (필수)
            </legend>
            {FAULTS.map(({ value, label, hint }) => (
              <label // NOSONAR: 라벨 글자가 표현식 깊이 3에 있어 규칙이 못 찾는 오탐. 접근 가능한 이름은 있다
                key={value}
                className="flex items-start gap-2 text-label"
              >
                <input
                  type="radio"
                  name="fault"
                  value={value}
                  checked={fault === value}
                  onChange={() => setFault(value)}
                  disabled={pending}
                  className="mt-0.5 size-4 accent-primary"
                />
                <span className="grid gap-0.5">
                  <span className="font-semibold">{label}</span>
                  <span className="text-caption text-muted-foreground">
                    {hint}
                  </span>
                </span>
              </label>
            ))}
            {(errors.fault ?? serverError('fault')) && (
              <p id={faultErrorId} className="text-label text-danger">
                {errors.fault ?? serverError('fault')}
              </p>
            )}
          </fieldset>

          <fieldset
            className="grid gap-2"
            aria-describedby={itemsError ? itemsErrorId : undefined}
          >
            <legend className="mb-2 text-label font-semibold">
              {'재제작할 품목 ('}
              <span className="tabular-nums">
                {selected.length}/{allItemNos.length}
              </span>
              {')'}
            </legend>
            <ul className="grid divide-y divide-border">
              {order.items.map((item) => {
                const warn = acknowledgedRuleText(item, 'operator');
                return (
                  <li key={item.itemNo} className="py-2 first:pt-0 last:pb-0">
                    <label // NOSONAR: 라벨 글자가 표현식 깊이 3에 있어 규칙이 못 찾는 오탐. 접근 가능한 이름은 있다
                      className="flex items-start gap-2 text-label"
                    >
                      <input
                        type="checkbox"
                        name="itemNo"
                        value={item.itemNo}
                        checked={selected.includes(item.itemNo)}
                        onChange={(event) =>
                          toggle(item.itemNo, event.target.checked)
                        }
                        disabled={pending}
                        aria-invalid={errors.items ? true : undefined}
                        className="mt-0.5 size-4 accent-primary"
                      />
                      <span className="grid min-w-0 gap-0.5">
                        <span className="font-mono font-semibold [overflow-wrap:anywhere]">
                          {item.fileName ?? item.itemNo}
                        </span>
                        <span className="text-caption text-muted-foreground">
                          <span className="font-mono">{item.itemNo}</span> ·
                          재제작 {item.remakeCount}회
                          {warn && ` · DFM 경고 동의: ${warn}`}
                        </span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
            {itemsError && (
              <p id={itemsErrorId} className="text-label text-danger">
                {itemsError}
              </p>
            )}
          </fieldset>

          {fault === 'CUSTOMER' && (
            <Field
              label="추가 청구액 (원, 공급가, 선택)"
              error={errors.charge ?? serverError('remakeChargeKrw')}
              description={
                <>
                  비우면 고른 품목의 합계 <Money amount={total} />을 청구해요.
                  부가세는 서버가 더해요. 청구 없이 되돌리려면 0을 입력해요.
                </>
              }
            >
              <Input
                name="charge"
                inputMode="numeric"
                autoComplete="off"
                value={charge}
                onChange={(event) => setCharge(event.target.value)}
                disabled={pending}
              />
            </Field>
          )}

          {generalError && (
            <p role="alert" className="text-label text-danger">
              {generalError.message}
            </p>
          )}
        </form>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button disabled={pending}>취소</Button>
        </DialogClose>
        <Button
          type="submit"
          form={formId}
          variant="primary"
          loading={pending}
          loadingText="되돌리는 중"
        >
          재제작으로 되돌리기
        </Button>
      </DialogFooter>
    </>
  );
}
