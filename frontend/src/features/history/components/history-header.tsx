'use client';

import Link from 'next/link';
import { buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useHistoryCounts } from '../hooks/use-history-counts';

const TABS = [
  { key: 'orders', label: '주문', href: '/orders' },
  { key: 'quotes', label: '견적', href: '/quotes' },
] as const;

export type HistoryTab = (typeof TABS)[number]['key'];

type HistoryHeaderProps = {
  current: HistoryTab;
  /** 지금 탭 목록에 조건이 걸려 있는지 */
  filtered: boolean;
  /** 조건 없는 지금 탭 목록을 받았으면 그 total. 탭 건수로 그대로 쓴다 */
  listTotal: number | undefined;
};

/**
 * 08 머리: 제목 · 새 견적 받기 · 주문/견적 탭 (와이어프레임 08). 탭은 각자 주소(/orders · /quotes)로 가는 링크.
 * 고객 화면이라 장식 아이콘(+) 없이 글자만 (docs/screens.md 5장 19번)
 */
export function HistoryHeader({
  current,
  filtered,
  listTotal,
}: HistoryHeaderProps) {
  const counts = useHistoryCounts({ current, filtered, listTotal });

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-page">내 주문 · 견적</h1>
        <Link
          href="/quote/new"
          className={buttonVariants({ variant: 'primary' })}
        >
          새 견적 받기
        </Link>
      </div>
      <nav aria-label="주문 · 견적 이력" className="border-b border-border">
        <ul className="flex">
          {TABS.map((tab) => {
            const active = tab.key === current;
            const count = counts[tab.key];
            return (
              <li key={tab.key} className="flex">
                <Link
                  href={tab.href}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    '-mb-px flex min-h-12 items-center border-b-2 border-transparent px-4 text-body whitespace-nowrap text-muted-foreground tabular-nums transition-colors hover:text-foreground',
                    active && 'border-b-primary font-bold text-foreground',
                  )}
                >
                  {count === undefined
                    ? tab.label
                    : `${tab.label} (${count.toLocaleString('ko-KR')})`}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}
