'use client';

import Link from 'next/link';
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
  /** 지금 탭의 건수가 바뀌면(견적 버리기) 늘린다 */
  countsKey?: number;
};

/**
 * 08 머리: 제목 · 주문/견적 탭 (와이어프레임 08). 두 탭이 같이 쓰고, 탭은 각자 주소(/orders · /quotes)로 가는 링크.
 * 견적 받기 버튼은 두지 않는다. 하나도 없으면 빈 상태 카드가, 그 밖에는 고객 메뉴가 맡는다 (docs/screens.md 5장 26번)
 */
export function HistoryHeader({
  current,
  filtered,
  listTotal,
  countsKey,
}: Readonly<HistoryHeaderProps>) {
  const counts = useHistoryCounts({
    current,
    filtered,
    listTotal,
    refreshKey: countsKey,
  });

  return (
    <div data-history-page className="grid gap-4">
      <h1 className="text-page">내 주문 · 견적</h1>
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
                  {tab.label}
                  {/* 건수를 모를 때(불러오는 중 · 실패)도 자리를 비워 두어 탭 폭 · 밑줄이 흔들리지 않게 한다 (S15P31D110-351) */}
                  {count === undefined ? (
                    <span aria-hidden="true" className="invisible">
                      {' (0)'}
                    </span>
                  ) : (
                    ` (${count.toLocaleString('ko-KR')})`
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}
