import {
  ORDER_STATUSES,
  orderStatusDisplay,
  paymentStatusDisplay,
} from '@/components/status/status-display';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Sentences } from '@/components/ui/sentences';
import {
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';
import {
  DUE_FILTERS,
  PAYMENT_STATUSES,
  type OpsOrderFilters,
} from '../utils/ops-order-query';

const DUE_LABELS = {
  UPCOMING: '오늘·이후 및 미입력',
  OVERDUE: '지난 희망 납기',
  UNSPECIFIED: '희망 납기 미입력',
  ALL: '전체 납기',
};

export function OpsOrderFilterForm({
  filters,
  error,
  onChange,
  onSubmit,
}: {
  filters: OpsOrderFilters;
  error?: string;
  onChange: (values: Partial<OpsOrderFilters>, immediate?: boolean) => void;
  onSubmit: () => void;
}) {
  return (
    <form
      role="search"
      aria-label="운영자 주문 조회 조건"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
      className="grid gap-4 rounded-card border border-border bg-card p-4"
    >
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <Field label="주문 상태">
          <NativeSelect
            value={filters.status}
            onChange={(event) =>
              onChange(
                { status: event.target.value as OpsOrderFilters['status'] },
                true,
              )
            }
          >
            <NativeSelectOption value="">진행할 주문 (기본)</NativeSelectOption>
            <NativeSelectOption value="ALL">전체 상태</NativeSelectOption>
            {ORDER_STATUSES.map((status) => (
              <NativeSelectOption key={status} value={status}>
                {orderStatusDisplay(status, 'operator').label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <Field label="결제 상태">
          <NativeSelect
            value={filters.paymentStatus}
            onChange={(event) =>
              onChange(
                {
                  paymentStatus: event.target
                    .value as OpsOrderFilters['paymentStatus'],
                },
                true,
              )
            }
          >
            <NativeSelectOption value="">전체 결제 상태</NativeSelectOption>
            {PAYMENT_STATUSES.map((status) => (
              <NativeSelectOption key={status} value={status}>
                {paymentStatusDisplay(status).label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <Field label="희망 납기">
          <NativeSelect
            value={filters.due}
            onChange={(event) =>
              onChange(
                { due: event.target.value as OpsOrderFilters['due'] },
                true,
              )
            }
          >
            {DUE_FILTERS.map((due) => (
              <NativeSelectOption key={due} value={due}>
                {DUE_LABELS[due]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <Field label="주문·품목 번호">
          <Input
            type="search"
            value={filters.q}
            maxLength={128}
            placeholder="번호 일부로 검색"
            onChange={(event) => onChange({ q: event.target.value })}
          />
        </Field>
        <Field
          label="고객 이메일"
          description="이메일의 시작 부분으로 검색합니다."
        >
          <Input
            type="search"
            value={filters.email}
            maxLength={255}
            autoCapitalize="none"
            spellCheck={false}
            placeholder="예: ap"
            onChange={(event) => onChange({ email: event.target.value })}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="주문일 시작">
            <Input
              type="date"
              value={filters.from}
              onChange={(event) => onChange({ from: event.target.value })}
            />
          </Field>
          <Field label="주문일 종료">
            <Input
              type="date"
              value={filters.to}
              onChange={(event) => onChange({ to: event.target.value })}
            />
          </Field>
        </div>
      </div>
      {error && (
        <p role="alert" className="text-label text-danger">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-caption text-muted-foreground">
          <Sentences text="조건은 함께 적용됩니다. 전체 이력은 전체 상태·전체 납기를 선택해주세요." />
        </p>
        <Button type="submit" disabled={Boolean(error)}>
          조회
        </Button>
      </div>
    </form>
  );
}
