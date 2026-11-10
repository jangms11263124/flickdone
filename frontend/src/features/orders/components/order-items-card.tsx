import { useId, type ReactNode } from 'react';
import type { StatusAudience } from '@/components/status/status-display';
import { Money } from '@/components/ui/amount';
import { MiddleTruncate } from '@/components/ui/middle-truncate';
import type { CatalogNames } from '@/features/quotes/api/quote-sheet-api';
import { formatMonthDay, formatQuantity } from '@/lib/format';
import type { OrderDetail } from '../api/order-detail-api';
import {
  acknowledgedRuleText,
  itemConditionParts,
  orientationLabel,
} from '../utils/order-detail';

/**
 * 품목 · 제작 조건. 구매할 때 복사한 제작 지시 스냅샷이라 지금 견적과 다를 수 있다.
 * 재질 · 후공정 이름을 못 받았으면 code 그대로 보인다. 줄마다 상자를 두지 않고 구분선으로 나눈다(docs/ui-rules.md 4.4)
 */
export function OrderItemsCard({
  items,
  names,
  audience = 'customer',
  cardAction,
  itemAction,
}: {
  items: OrderDetail['items'];
  names: CatalogNames | null;
  /** 운영자 화면(10)은 제작 지시를 위해 품목 번호 · DFM 경고 동의 · 외부 참조도 보인다 */
  audience?: StatusAudience;
  cardAction?: ReactNode;
  /** 품목 아래에 붙는 행동(운영자 화면의 출력용 파일 받기). 고객 화면은 넘기지 않는다 */
  itemAction?: (item: OrderDetail['items'][number]) => ReactNode;
}) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className="grid gap-4 rounded-card border border-border bg-card p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={titleId} className="text-title font-semibold">
          품목{' '}
          <span className="font-normal text-muted-foreground tabular-nums">
            {items.length}개
          </span>
        </h2>
        {cardAction}
      </div>
      <ul className="grid divide-y divide-border">
        {items.map((item) => (
          <li
            key={item.itemNo}
            className="grid gap-1.5 py-4 first:pt-0 last:pb-0"
          >
            <div className="flex items-baseline justify-between gap-3">
              {/* w-0 flex-1: 줄바꿈 없는 긴 파일명이 부모 그리드 열 폭을 키우지 않게 한다 */}
              <div className="w-0 min-w-0 flex-1 font-mono font-semibold">
                <MiddleTruncate text={item.fileName ?? item.itemNo} />
              </div>
              <Money amount={item.lineTotal} className="text-body" />
            </div>
            <p className="text-label text-muted-foreground [overflow-wrap:anywhere]">
              {[
                ...itemConditionParts(item, names),
                formatQuantity(item.quantity),
              ].join(' · ')}
            </p>
            <dl className="flex flex-wrap gap-x-4 gap-y-1 text-caption text-muted-foreground">
              <Detail label="출력 방향">
                {orientationLabel(item.orientation)}
              </Detail>
              <Detail label="희망 납기">
                {item.requestedDueDate
                  ? formatMonthDay(item.requestedDueDate)
                  : '미입력'}
              </Detail>
              <Detail label="재제작">{item.remakeCount}회</Detail>
              {audience === 'operator' && (
                <>
                  <Detail label="품목 번호">
                    <span className="font-mono">{item.itemNo}</span>
                  </Detail>
                  {item.externalRef && (
                    <Detail label="외부 참조">
                      <span className="font-mono [overflow-wrap:anywhere]">
                        {item.externalRef}
                      </span>
                    </Detail>
                  )}
                  {acknowledgedRuleText(item) && (
                    <Detail label="DFM 경고 동의">
                      {acknowledgedRuleText(item)}
                    </Detail>
                  )}
                </>
              )}
            </dl>
            {itemAction?.(item)}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-1.5">
      <dt>{label}</dt>
      <dd className="text-foreground tabular-nums">{children}</dd>
    </div>
  );
}
