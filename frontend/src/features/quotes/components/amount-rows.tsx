import type { Ref } from 'react';
import { ChevronDown } from 'lucide-react';
import { Money } from '@/components/ui/amount';
import { cn } from '@/lib/utils';

/**
 * 금액 한 줄 (왼쪽 이름 · 오른쪽 금액). 견적서 · 주문 확정 · 주문 상세 금액 카드와 02 금액 자세히가 쓴다.
 * min-w-0: 그리드 안에서도 긴 이름이 줄어들어 금액이 칸 밖으로 밀리지 않게
 */
export const AMOUNT_ROW =
  'flex min-w-0 items-baseline justify-between gap-3 text-right [&>dt]:text-left';

/**
 * 부가세를 더하기 전 금액(공급가) 한 줄. 02 금액 자세히가 쓴다.
 * '공급가'는 고객이 잘 모르는 말이라 화면에는 '부가세 전 금액'으로 쓴다 (S15P31D110-326)
 */
export function SupplyRow({
  total,
  className,
}: Readonly<{ total: number; className?: string }>) {
  return (
    <div className={cn(AMOUNT_ROW, className)}>
      <dt>
        부가세 전 금액
        <span className="block text-caption text-muted-foreground">
          100원 단위 반올림
        </span>
      </dt>
      <dd className="font-semibold">
        <Money amount={total} />
      </dd>
    </div>
  );
}

/** 부가세 한 줄. 이름은 주문 상세처럼 응답의 세율로 바꿀 수 있다 */
export function VatRow({
  vat,
  label = '부가세 (10%)',
}: Readonly<{ vat: number; label?: string }>) {
  return (
    <div className={AMOUNT_ROW}>
      <dt className="text-muted-foreground">{label}</dt>
      <dd>
        <Money amount={vat} />
      </dd>
    </div>
  );
}

/**
 * 금액 카드 맨 위의 낼 돈 한 줄(부가세 포함). 견적서 · 주문 확정은 '합계', 주문 상세는 '청구 금액'.
 * 낼 돈은 파랑(primary)으로 칠해 카드 안 다른 금액과 나눈다(QA 97 · 101).
 * 취소 · 반려된 주문처럼 더 낼 돈이 없으면 quiet로 크게 두지 않고 칠하지도 않는다.
 * ref: 견적서 · 주문 확정 아래 바가 이 줄이 보이는지 보고 같은 금액을 숨긴다 (S15P31D110-333)
 */
export function TotalAmountRow({
  label,
  amount,
  quiet = false,
  ref,
}: Readonly<{
  label: string;
  amount: number;
  quiet?: boolean;
  ref?: Ref<HTMLDivElement>;
}>) {
  return (
    <dl className="grid text-body">
      <div ref={ref} className={AMOUNT_ROW}>
        <dt className={quiet ? undefined : 'text-title'}>
          {label}
          <span className="block text-caption text-muted-foreground">
            부가세 포함
          </span>
        </dt>
        <dd>
          <Money
            amount={amount}
            className={quiet ? 'font-semibold' : 'text-price text-primary'}
          />
        </dd>
      </div>
    </dl>
  );
}

/**
 * '금액 구성' 접기: 품목 금액 합계 → 부가세 전 금액 → 부가세.
 * 견적서 · 주문 확정 · 주문 상세(고객)가 같은 순서 · 같은 이름으로 쓴다. 거의 같은 숫자가 합계 위에 줄지어
 * 계산이 틀렸나 싶지 않게 처음엔 닫아 둔다. 값은 응답 그대로다 (S15P31D110-333).
 * 반올림 설명('품목 금액 합계를 100원 단위로 반올림')은 QA 96 · 108로 뺐다
 */
export function AmountBreakdown({
  itemsLabel,
  itemsTotal,
  total,
  vat,
  vatLabel,
}: Readonly<{
  /**
   * '품목 금액 합계 (2품목)', 금액이 정해지지 않은 품목이 있으면 '(3품목 중 2품목)'.
   * 빼면 그 줄 없이 부가세 전 금액 · 부가세만 둔다(07 주문 상세, QA 후속 2026-11-13)
   */
  itemsLabel?: string;
  itemsTotal?: number;
  total: number;
  vat: number;
  vatLabel?: string;
}>) {
  return (
    <details className="group border-t border-border">
      <summary className="-mb-2 flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 pt-2 text-label font-semibold text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
        금액 구성
        <ChevronDown
          aria-hidden="true"
          className="size-4 transition-transform group-open:rotate-180"
        />
      </summary>
      <dl className="grid gap-2 pt-4 text-label">
        {itemsLabel !== undefined && itemsTotal !== undefined && (
          <div className={AMOUNT_ROW}>
            <dt className="text-muted-foreground">{itemsLabel}</dt>
            <dd>
              <Money amount={itemsTotal} />
            </dd>
          </div>
        )}
        <div className={AMOUNT_ROW}>
          <dt className="text-muted-foreground">부가세 전 금액</dt>
          <dd>
            <Money amount={total} />
          </dd>
        </div>
        <VatRow vat={vat} label={vatLabel} />
      </dl>
    </details>
  );
}
