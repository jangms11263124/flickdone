import { useEffect, useEffectEvent, useId, useRef } from 'react';
import { ChevronUp, LoaderCircle } from 'lucide-react';
import { Money } from '@/components/ui/amount';
import { Button } from '@/components/ui/button';
import { MiddleTruncate } from '@/components/ui/middle-truncate';
import { formatMoney, formatMonthDay, formatQuantity } from '@/lib/format';
import { cn } from '@/lib/utils';
import type {
  EstimatePrice,
  ItemEstimateView,
  TotalEstimateView,
} from '../utils/live-estimate';
import { lineBreakdown, minimumOrderAmount } from '../utils/quote-sheet';
import { AMOUNT_ROW, SupplyRow, VatRow } from './quote-summary';

type EstimateTotalShown = Extract<TotalEstimateView, { kind: 'total' }>;

/** 다시 계산하는 중: 금액 앞의 작은 표시. 줄 수를 그대로 두어 아래 바 높이가 바뀌지 않게 한다 */
function Updating() {
  return (
    <>
      <LoaderCircle
        aria-hidden="true"
        className="size-4 self-center text-muted-foreground motion-safe:animate-spin"
      />
      <span className="sr-only">다시 계산하는 중</span>
    </>
  );
}

/**
 * '10개 · 5% 할인 · 부가세 별도'. 파일 금액은 공급가라 합계(부가세 포함)와 기준을 밝힌다.
 * 할인은 05 단가 내역처럼 할인율로 금액이 맞을 때만 적는다 (운영자가 정한 금액이면 빼기)
 */
function priceBasis(price: EstimatePrice, quantity: number) {
  const line = lineBreakdown(price, quantity);
  return [
    formatQuantity(quantity),
    ...(line.discount !== null && line.discountPercent > 0
      ? [`${line.discountPercent}% 할인`]
      : []),
    '부가세 별도',
  ].join(' · ');
}

/**
 * 02 조건 칸 아래: 고른 파일의 예상 금액 (docs/screens.md 5장 25번).
 * 견적을 받기 전이라 "예상 금액"이다. 다시 계산하는 동안은 앞 금액을 흐리게 두고, 끝나면 읽어 준다
 */
export function ItemEstimate({
  view,
  label = '이 파일 예상 금액',
  className,
}: Readonly<{
  view: ItemEstimateView;
  /** 05-2 조건 바꾸기는 '이 품목 금액' */
  label?: string;
  className?: string;
}>) {
  const updating = view.kind === 'price' && view.updating;
  return (
    <dl
      aria-live="polite"
      aria-busy={updating}
      className={cn('grid gap-1 border-t border-border pt-4', className)}
    >
      <div className={AMOUNT_ROW}>
        <dt className="text-label font-semibold">{label}</dt>
        <dd className="flex items-baseline gap-2">
          {view.kind === 'price' ? (
            <>
              {updating && <Updating />}
              <Money
                amount={view.price.lineTotal}
                className={cn(
                  'text-title font-semibold',
                  updating && 'text-muted-foreground',
                )}
              />
            </>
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
          <dt className="sr-only">계산 기준</dt>
          <dd className="ml-auto text-caption text-muted-foreground">
            {priceBasis(view.price, view.quantity)}
          </dd>
        </div>
      )}
    </dl>
  );
}

/**
 * 02 아래 바 '견적 받기' 왼쪽: 예상 금액 합계(부가세 포함) · 예상 납기 (docs/screens.md 5장 25번).
 * 금액을 정하지 못한 품목이 있으면(partial) "지금까지 예상 금액"으로 쓰고 그 품목은 나중에 더한다고 알린다. 빠진 것보다 지금 상태를 말한다.
 * 이때 납기 · 최소 주문 금액은 확정해 안내하지 않는다 (docs/quote-api-guide.md).
 * 안내는 할 일이 있을 때만 한 줄 더 둔다. 다시 계산하는 동안에도 줄 수를 그대로 두어 아래 바 높이가 바뀌지 않는다.
 * 좁은 화면에서는 합계 한 줄만 보이고, 자세히를 누르면 납기 · 안내 · 금액 자세히를 펼친다.
 * 펼친 뒤 바깥을 누르거나 Esc를 누르면 닫는다(넓은 화면의 창이 조건 칸을 가리지 않게)
 */
export function EstimateTotal({
  view,
  onRetry,
  requestedDueDate,
  open,
  onOpenChange,
  label,
  change = null,
  dueChange = null,
  detailId,
  align = 'end',
  className,
}: Readonly<{
  view: TotalEstimateView;
  onRetry: () => void;
  requestedDueDate: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 합계 이름. 05-2 조건 바꾸기는 '지금 견적 합계' · '바꾼 견적 합계'. 금액을 정하지 못한 품목이 있으면 '지금까지 예상 금액' */
  label?: string;
  /** 05-2 조건 바꾸기: 지금 견적서보다 합계가 바뀐 금액. 모르면(다시 계산하는 중 · 바꾸지 않음) null. 좁은 화면에서도 접지 않는다 */
  change?: number | null;
  /** 05-2 조건 바꾸기: 지금 견적서보다 예상 납기가 바뀐 날 수(늦어지면 +). change와 같은 줄에 붙인다 */
  dueChange?: number | null;
  /**
   * 금액 자세히를 다른 곳(05-2 대화상자 본문 맨 아래 EstimateBreakdown)에 그릴 때 그 id.
   * 주면 여기서는 펼침 버튼만 두고, 펼쳐도 높이가 그대로이게 부가세 · 납기 줄을 좁은 화면에서도 접지 않는다
   */
  detailId?: string;
  /** 넓은 화면에서 글을 붙일 쪽. 02 아래 바는 버튼 옆 오른쪽, 05-2는 아래 줄 왼쪽 */
  align?: 'start' | 'end';
  /** 아래 바 안 자리 (넓은 화면의 줄 · 칸) */
  className?: string;
}>) {
  const ownDetailId = useId();
  const external = detailId !== undefined;
  const controlsId = detailId ?? ownDetailId;
  const root = useRef<HTMLDivElement>(null);
  // 띄운 창일 때만 바깥 누름 · Esc로 닫는다. 본문에 펼친 내역은 그대로 둔다
  const shown = open && view?.kind === 'total' && !external;
  const close = useEffectEvent(() => onOpenChange(false));
  useEffect(() => {
    if (!shown) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && root.current?.contains(event.target))
        return;
      close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [shown]);
  if (!view) return null;
  if (view.kind === 'failed') {
    return (
      <div
        className={cn(
          'flex flex-wrap items-center gap-x-2 lg:justify-end',
          className,
        )}
      >
        {/* 새로 생기는 실패 안내라 alert로 읽힌다 (docs/ui-rules.md 10.4) */}
        <p role="alert" className="text-label text-warning">
          금액을 계산하지 못했어요
        </p>
        <Button variant="quiet" onClick={onRetry}>
          다시 계산하기
        </Button>
      </div>
    );
  }
  if (view.kind === 'text') {
    return (
      <p
        className={cn(
          'text-label text-muted-foreground lg:text-right',
          className,
        )}
      >
        {view.text}
      </p>
    );
  }

  const { summary, undecided, lines, updating } = view;
  const expected = summary.partial ? null : summary.expectedDueDate;
  const notices = totalNotices(summary, expected, requestedDueDate);
  const end = align === 'end';
  return (
    <div
      ref={root}
      className={cn(
        'relative flex flex-wrap items-start gap-x-1',
        end && 'lg:justify-end',
        className,
      )}
    >
      {/* 합계 · 차액 · 안내가 바뀌면 읽어 준다(펼침 버튼은 빼고). 다시 계산하는 동안은 기다렸다 읽는다 */}
      <div
        aria-live="polite"
        aria-busy={updating}
        className={cn(
          'grid min-w-0 flex-1 gap-0.5 lg:flex-none',
          end && 'lg:justify-items-end',
        )}
      >
        <p className="flex items-center justify-between gap-2">
          <span className="text-label text-muted-foreground">
            {undecided > 0 ? '지금까지 예상 금액' : (label ?? '예상 금액 합계')}
          </span>
          <span className="flex items-center gap-2">
            {updating && <Updating />}
            <Money
              amount={summary.totalWithVat}
              className={cn(
                'text-section font-bold',
                updating && 'text-muted-foreground',
              )}
            />
          </span>
        </p>
        {change !== null && (
          // 바꿔서 얼마나 달라졌는지가 05-2에서 가장 궁금한 값이라 좁은 화면에서도 접지 않는다.
          // 오르면(늦어지면) 경고색, 내리면(빨라지면) 성공색이고 글로도 알린다(색만으로 구분하지 않는다)
          <p className="text-caption">
            <span className={changeTone(change)}>{changeText(change)}</span>
            {dueChange !== null && dueChange !== 0 && (
              <>
                <span className="text-muted-foreground"> · </span>
                <span className={changeTone(dueChange)}>
                  {dueText(dueChange)}
                </span>
              </>
            )}
          </p>
        )}
        <div
          className={cn(
            'grid gap-0.5',
            end && 'lg:justify-items-end',
            !open && !external && 'max-lg:sr-only',
          )}
        >
          <p className="text-caption text-muted-foreground">
            부가세 포함
            {expected && ` · 예상 납기 ${formatMonthDay(expected)}`}
            {undecided > 0 && ` · 파일 ${undecided}개는 나중에 더해요`}
          </p>
          {notices.map((notice) => (
            <p
              key={notice.text}
              className={cn('text-caption', notice.className)}
            >
              {notice.text}
            </p>
          ))}
        </div>
      </div>
      <button
        type="button"
        // 보이는 글(자세히 · 접기)을 담아 무엇을 여는지 밝힌다
        aria-label={open ? '금액 접기' : '금액 자세히'}
        aria-expanded={open}
        // 닫혀 있으면 창이 없어 가리킬 곳이 없다
        aria-controls={open ? controlsId : undefined}
        onClick={() => onOpenChange(!open)}
        className="-mt-1.5 inline-flex min-h-11 shrink-0 items-center gap-0.5 rounded-button px-2 text-caption text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        {open ? '접기' : '자세히'}
        <ChevronUp
          aria-hidden="true"
          className={cn('size-4 transition-transform', open && 'rotate-180')}
        />
      </button>
      {open && !external && (
        <EstimateDetail id={controlsId} summary={summary} lines={lines} />
      )}
    </div>
  );
}

/**
 * 05-2 조건 바꾸기 본문 맨 아래의 금액 자세히. 위 칸과 같은 폭에 두고,
 * 합계 · 예상 납기는 아래 줄(EstimateTotal detailId)에 늘 보이니 되풀이하지 않는다.
 * 대화상자 안 상자라 테두리 없이 옅은 바탕으로 둔다. 대화상자 바탕이 bg-card와 같은 색이라
 * 테두리 상자에 bg-card를 칠해도 빈 칸처럼 보인다 (docs/ui-rules.md 3.2)
 */
export function EstimateBreakdown({
  id,
  view,
}: Readonly<{ id: string; view: EstimateTotalShown }>) {
  const headingId = useId();
  const { summary, lines, updating } = view;
  return (
    <section
      id={id}
      aria-labelledby={headingId}
      className="grid gap-3 rounded-card bg-secondary p-4"
    >
      <h3 id={headingId} className="text-label font-semibold">
        금액 자세히
      </h3>
      <dl
        className={cn(
          'grid gap-2 text-label',
          // 투명도로 흐리면 대비가 모자라 흐린 글자색으로 둔다 (docs/ui-rules.md 10.3)
          updating && 'text-muted-foreground',
        )}
      >
        <DetailRows summary={summary} lines={lines} />
      </dl>
    </section>
  );
}

/** 05-2 조건 바꾸기: 지금 견적서와 비교한 합계 */
function changeText(change: number) {
  if (change === 0) return '지금과 금액이 같아요';
  return `지금보다 ${formatMoney(Math.abs(change))} ${change > 0 ? '올라요' : '내려요'}`;
}

/** 05-2 조건 바꾸기: 지금 견적서와 비교한 예상 납기 */
function dueText(days: number) {
  return `납기 ${Math.abs(days)}일 ${days > 0 ? '늦어요' : '빨라요'}`;
}

/** 금액 · 납기 차이 색: 늘면 경고, 줄면 성공 */
function changeTone(change: number) {
  if (change > 0) return 'text-warning';
  if (change < 0) return 'text-success';
  return 'text-muted-foreground';
}

/** 합계 아래 안내: 할 일이 있을 때만. 주문을 막는 최소 주문 금액을 먼저, 그다음 희망 수령일보다 늦음 */
function totalNotices(
  summary: EstimateTotalShown['summary'],
  expected: string | null,
  requestedDueDate: string | null,
) {
  const notices: { text: string; className: string }[] = [];
  if (!summary.partial && !summary.minimumOrderMet) {
    notices.push({
      text: `최소 주문까지 ${formatMoney(summary.shortfallKrw)} 남았어요`,
      className: 'text-info',
    });
  }
  if (expected && requestedDueDate && expected > requestedDueDate) {
    notices.push({ text: '희망 수령일보다 늦어요', className: 'text-warning' });
  }
  return notices;
}

/**
 * 금액 자세히: 03 견적 금액과 같은 줄 (파일별 금액 → 공급가 → 최소 주문 금액 → 부가세 → 합계).
 * 좁은 화면은 펼친 아래 바 안에, 넓은 화면은 아래 바 위에 띄운다
 */
function EstimateDetail({
  id,
  summary,
  lines,
}: Readonly<{
  id: string;
  summary: EstimateTotalShown['summary'];
  lines: EstimateTotalShown['lines'];
}>) {
  return (
    <dl
      id={id}
      className="mt-2 grid basis-full gap-2 border-t border-border pt-3 text-label lg:absolute lg:right-0 lg:bottom-full lg:mt-0 lg:mb-4 lg:w-80 lg:rounded-card lg:border lg:bg-card lg:p-4 lg:shadow-dialog"
    >
      <DetailRows summary={summary} lines={lines} />
      <div className={AMOUNT_ROW}>
        <dt className="font-semibold">
          {summary.partial ? '부분 합계' : '합계'}
        </dt>
        <dd>
          <Money amount={summary.totalWithVat} className="font-semibold" />
        </dd>
      </div>
    </dl>
  );
}

/** 금액 자세히의 줄: 파일별 금액(05-2는 바뀐 품목의 차이까지) → 공급가 → 최소 주문 금액 → 부가세 */
function DetailRows({
  summary,
  lines,
}: Readonly<{
  summary: EstimateTotalShown['summary'];
  lines: EstimateTotalShown['lines'];
}>) {
  return (
    <>
      {lines.map((line) => (
        <div key={line.itemNo} className={AMOUNT_ROW}>
          <dt className="min-w-0 font-mono text-muted-foreground">
            <MiddleTruncate text={line.name} />
          </dt>
          <dd>
            {line.lineTotal === null ? (
              <span className="text-muted-foreground">미정</span>
            ) : (
              <Money amount={line.lineTotal} />
            )}
            {/* 05-2: 그 품목이 합계를 얼마나 바꿨는지. 그대로인 품목은 적지 않는다 */}
            {line.change != null && line.change !== 0 && (
              <span
                className={cn('block text-caption', changeTone(line.change))}
              >
                {line.change > 0 ? '+' : '−'}
                {formatMoney(Math.abs(line.change))}
              </span>
            )}
          </dd>
        </div>
      ))}
      <SupplyRow
        total={summary.total}
        className="border-t border-border pt-2"
      />
      {!summary.partial && !summary.minimumOrderMet && (
        <div className={AMOUNT_ROW}>
          <dt className="text-info">최소 주문 금액 (부가세 별도)</dt>
          <dd className="text-info">
            <Money amount={minimumOrderAmount(summary)} />
          </dd>
        </div>
      )}
      <VatRow vat={summary.vat} />
    </>
  );
}
