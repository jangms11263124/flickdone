import { Money } from '@/components/ui/amount';
import { Button } from '@/components/ui/button';
import { formatMoney, formatQuantity } from '@/lib/format';
import { cn } from '@/lib/utils';
import type {
  ItemEstimateView,
  TotalEstimateView,
} from '../utils/live-estimate';
import { AMOUNT_ROW } from './quote-summary';

/**
 * 02 조건 칸 아래: 고른 파일의 예상 금액 (docs/screens.md 5장 25번).
 * 견적을 받기 전이라 "예상 금액"이다. 다시 계산하는 동안은 앞 금액을 흐리게 두고, 끝나면 읽어 준다
 */
export function ItemEstimate({ view }: Readonly<{ view: ItemEstimateView }>) {
  const updating = view.kind === 'price' && view.updating;
  return (
    <dl
      aria-live="polite"
      aria-busy={updating}
      className="grid gap-1 border-t border-border pt-4"
    >
      <div className={AMOUNT_ROW}>
        <dt className="text-label font-semibold">이 파일 예상 금액</dt>
        <dd>
          {view.kind === 'price' ? (
            <Money
              amount={view.price.lineTotal}
              className={cn(
                'text-title font-semibold',
                updating && 'text-muted-foreground',
              )}
            />
          ) : (
            <span className="text-label text-muted-foreground">
              {view.kind === 'undecided'
                ? '운영자가 확인하고 알려드려요'
                : view.text}
            </span>
          )}
        </dd>
      </div>
      {view.kind === 'price' && view.quantity !== null && (
        <div className={AMOUNT_ROW}>
          <dt className="sr-only">수량</dt>
          <dd className="ml-auto text-caption text-muted-foreground">
            {updating
              ? '다시 계산하는 중'
              : `${formatQuantity(view.quantity)} 기준`}
          </dd>
        </div>
      )}
    </dl>
  );
}

/**
 * 02 아래 바 '견적 받기' 왼쪽: 예상 금액 합계(부가세 포함) · 예상 납기.
 * 금액을 정하지 못한 품목이 있으면(partial) 그 품목을 뺀 합계라고 알리고, 납기 · 최소 주문 금액은 확정해 안내하지 않는다 (docs/quote-api-guide.md)
 */
export function EstimateTotal({
  view,
  onRetry,
}: Readonly<{ view: TotalEstimateView; onRetry: () => void }>) {
  if (!view) return null;
  if (view.kind === 'failed') {
    return (
      <div className="flex flex-wrap items-center gap-x-2 lg:justify-end">
        <p className="text-label text-warning">금액을 계산하지 못했어요</p>
        <Button variant="quiet" onClick={onRetry}>
          다시 계산하기
        </Button>
      </div>
    );
  }
  if (view.kind === 'text') {
    return (
      <p className="text-label text-muted-foreground lg:text-right">
        {view.text}
      </p>
    );
  }

  const { summary, undecided, updating } = view;
  const due =
    !summary.partial && summary.expectedDueDate
      ? ` · 예상 납기 ${summary.expectedDueDate.slice(5)}`
      : '';
  return (
    <div className="grid gap-0.5 lg:justify-items-end">
      <p className="flex items-baseline justify-between gap-2">
        <span className="text-label text-muted-foreground">
          {undecided > 0
            ? `예상 금액 · 미정 ${undecided}개 빼고`
            : '예상 금액 합계'}
        </span>
        <Money
          amount={summary.totalWithVat}
          className={cn(
            'text-title font-semibold',
            updating && 'text-muted-foreground',
          )}
        />
      </p>
      <p className="text-caption text-muted-foreground">
        {updating ? '다시 계산하는 중' : `부가세 포함${due}`}
      </p>
      {!updating && !summary.partial && !summary.minimumOrderMet && (
        <p className="text-caption text-warning">
          주문하려면 공급가 {formatMoney(summary.shortfallKrw)}이 더 필요해요
        </p>
      )}
    </div>
  );
}
