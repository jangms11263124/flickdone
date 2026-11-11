import { LoaderCircle } from 'lucide-react';
import { Money } from '@/components/ui/amount';
import { formatDate } from '@/lib/format-date';
import { cn } from '@/lib/utils';

/** 다시 계산하는 중: 금액 앞의 작은 표시. 줄 수를 그대로 두어 아래 바 높이가 바뀌지 않게 한다 */
export function Updating() {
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
 * 아래 바의 합계 한 줄: 왼쪽 이름 · 오른쪽 큰 금액(부가세 포함).
 * 제작 조건(EstimateTotal) · 견적서(SheetTotal) 아래 바가 같은 모양을 쓴다. 다시 계산하는 동안은 금액을 흐리게 둔다
 */
export function TotalLine({
  label,
  amount,
  updating = false,
  className,
}: Readonly<{
  label: string;
  amount: number;
  updating?: boolean;
  /** 줄 배치 덧붙임. 견적서 아래 바는 넓은 칸이라 넓은 화면에서 이름 · 금액을 붙인다 */
  className?: string;
}>) {
  return (
    <p className={cn('flex items-center justify-between gap-2', className)}>
      <span className="text-label text-muted-foreground">{label}</span>
      <span className="flex items-center gap-2">
        {updating && <Updating />}
        <Money
          amount={amount}
          className={cn(
            'text-section font-bold',
            updating && 'text-muted-foreground',
          )}
        />
      </span>
    </p>
  );
}

/** 합계 아래 작은 줄 '부가세 포함 · 예상 납기 11월 12일 (목)'. 납기를 모르면(금액 미정 품목 포함) 앞만 */
export function totalCaption(expectedDueDate: string | null) {
  return expectedDueDate
    ? `부가세 포함 · 예상 납기 ${formatDate(expectedDueDate)}`
    : '부가세 포함';
}

/**
 * 금액 카드 합계가 '보인다'고 보는 영역: 아래 바(넓은 화면 한 줄 약 100px, 막힌 이유가 두 줄이면 더 높다)에 가린 곳은 넉넉히 뺀다.
 * 바 뒤에 가린 합계를 보인다고 여겨 아래 바 합계까지 숨기는 일이 없게 한다. 견적서 · 주문 확정 아래 바가 같은 값을 쓴다
 */
export const ABOVE_BOTTOM_BAR = '0px 0px -160px 0px';

/**
 * 넓은 화면(lg 이상)에서 금액 카드 합계가 보이는 동안 아래 바 합계를 숨긴다. 자리는 그대로 둬 바 높이 · 버튼 자리가 바뀌지 않는다.
 * 휴대폰은 금액 카드가 두세 화면 아래라 아래 바 합계를 늘 둔다 (S15P31D110-333)
 */
export function barTotalClass(cardTotalSeen: boolean) {
  return cn(
    'motion-safe:transition-[opacity,visibility] motion-safe:duration-200',
    cardTotalSeen && 'lg:invisible lg:opacity-0',
  );
}
