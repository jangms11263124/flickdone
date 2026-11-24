import { useId, type ReactNode } from 'react';
import type { StatusAudience } from '@/components/status/status-display';
import { ModelFileDownload } from '@/features/files/components/model-file-download';
import { RenameFileButton } from '@/features/files/components/rename-file';
import { Money } from '@/components/ui/amount';
import { MiddleTruncate } from '@/components/ui/middle-truncate';
import type { CatalogNames } from '@/features/quotes/api/quote-sheet-api';
import { formatQuantity } from '@/lib/format';
import type { OrderDetail } from '../api/order-detail-api';
import {
  acknowledgedRuleText,
  itemConditionParts,
  orderDateText,
  orientationLabel,
} from '../utils/order-detail';

/**
 * 품목 · 제작 조건. 구매할 때 복사한 제작 지시 스냅샷이라 지금 견적과 다를 수 있다.
 * 재질 · 후공정 이름을 못 받았으면 code 그대로 보인다. 줄마다 상자를 두지 않고 구분선으로 나눈다(docs/ui-rules.md 4.4).
 * 고객 화면은 기본값과 같은 세부 칸(출력 방향 · 희망 납기 · 재제작)을 감춘다
 */
export function OrderItemsCard({
  items,
  names,
  audience = 'customer',
  footerAction,
  itemAction,
  onRenamed,
  downloadable = false,
}: Readonly<{
  items: OrderDetail['items'];
  names: CatalogNames | null;
  /** 운영자 화면(10)은 제작 지시를 위해 품목 번호 · DFM 경고 동의 · 외부 참조도 보인다 */
  audience?: StatusAudience;
  footerAction?: ReactNode;
  /** 품목 아래에 붙는 행동(운영자 화면의 출력용 파일 받기). 고객 화면은 넘기지 않는다 */
  itemAction?: (item: OrderDetail['items'][number]) => ReactNode;
  /** 고객 주문 상세: 파일 이름을 바꾼 뒤 주문을 다시 읽는다. 있으면 이름 옆에 연필을 둔다 (4차 QA 8번) */
  onRenamed?: () => void;
  /** 이름 옆에 모델 원본 받기 아이콘을 둔다(고객 · 운영자 주문 상세, 5차 QA 24번) */
  downloadable?: boolean;
}>) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className="grid gap-4 rounded-card border border-border bg-card p-4"
    >
      <h2 id={titleId} className="text-title font-semibold">
        품목{' '}
        <span className="font-normal text-muted-foreground tabular-nums">
          {items.length}개
        </span>
      </h2>
      <ul className="grid divide-y divide-border">
        {items.map((item) => (
          <li
            key={item.itemNo}
            className="grid gap-1.5 py-4 first:pt-0 last:pb-0"
          >
            <div className="flex items-baseline justify-between gap-3">
              {/* w-0 flex-1: 줄바꿈 없는 긴 파일명이 부모 그리드 열 폭을 키우지 않게 한다 */}
              <div className="flex w-0 min-w-0 flex-1 items-center gap-1">
                <div className="min-w-0 font-mono font-semibold">
                  <MiddleTruncate text={item.fileName ?? item.itemNo} />
                </div>
                {onRenamed && (
                  <RenameFileButton
                    name={item.fileName ?? item.itemNo}
                    fileId={item.fileId}
                    onRenamed={onRenamed}
                    className="shrink-0"
                  />
                )}
                {downloadable && (
                  <ModelFileDownload
                    fileId={item.fileId}
                    name={item.fileName ?? item.itemNo}
                    // 운영자는 아래 출력용 파일(제작용 mm)과 헷갈리지 않게 원본임을 밝힌다
                    label={
                      audience === 'operator' ? '원본 파일 받기' : undefined
                    }
                    alertAlign="start"
                    // 연필이 있으면 한 묶음으로 보이게 둘 사이를 좁힌다
                    className={onRenamed ? '-ml-1.5' : undefined}
                  />
                )}
              </div>
              <Money amount={item.lineTotal} className="text-body" />
            </div>
            <p className="text-label text-muted-foreground [overflow-wrap:anywhere]">
              {[
                ...itemConditionParts(item, names, audience),
                formatQuantity(item.quantity),
              ].join(' · ')}
            </p>
            {(audience === 'operator' || hasCustomerDetail(item)) && (
              <dl className="flex flex-wrap gap-x-4 gap-y-1 text-caption text-muted-foreground">
                {(audience === 'operator' ||
                  item.orientation !== 'ORIGINAL') && (
                  <Detail label="출력 방향">
                    {orientationLabel(item.orientation, audience)}
                  </Detail>
                )}
                {(audience === 'operator' || item.requestedDueDate) && (
                  <Detail label="희망 납기">
                    {item.requestedDueDate
                      ? orderDateText(item.requestedDueDate, audience)
                      : '미입력'}
                  </Detail>
                )}
                {(audience === 'operator' || item.remakeCount > 0) && (
                  <Detail label="재제작">{item.remakeCount}회</Detail>
                )}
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
                    {acknowledgedRuleText(item, audience) && (
                      <Detail label="DFM 경고 동의">
                        {acknowledgedRuleText(item, audience)}
                      </Detail>
                    )}
                  </>
                )}
              </dl>
            )}
            {itemAction?.(item)}
          </li>
        ))}
      </ul>
      {footerAction}
    </section>
  );
}

/**
 * 고객 화면은 기본값(원래 방향 · 품목 희망 납기 없음 · 재제작 0회)을 줄마다 되풀이하지 않는다.
 * 기본값과 다른 칸이 하나라도 있을 때만 세부 줄을 보인다
 */
function hasCustomerDetail(item: OrderDetail['items'][number]) {
  return (
    item.orientation !== 'ORIGINAL' ||
    item.requestedDueDate !== null ||
    item.remakeCount > 0
  );
}

function Detail({
  label,
  children,
}: Readonly<{ label: string; children: ReactNode }>) {
  return (
    <div className="flex gap-1.5">
      <dt>{label}</dt>
      <dd className="text-foreground tabular-nums">{children}</dd>
    </div>
  );
}
