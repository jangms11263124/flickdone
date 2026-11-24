import type { ReactNode } from 'react';
import { Money } from '@/components/ui/amount';

/** 상세의 '라벨 : 값' 한 줄. 값이 길어도 칸을 넘치지 않는다 */
export function DetailValue({
  label,
  children,
}: Readonly<{
  label: string;
  children: ReactNode;
}>) {
  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-start gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 wrap-anywhere">{children}</dd>
    </div>
  );
}

/** 값이 없으면(null) 0원과 헷갈리지 않게 '없음'으로 보인다 */
export function OptionalMoney({ amount }: { amount: number | null }) {
  return amount === null ? (
    <span className="text-muted-foreground">없음</span>
  ) : (
    <Money amount={amount} />
  );
}
