'use client';

import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Money } from '@/components/ui/amount';
import type { Finish } from '../api/masters-api';
import { PRICING_TYPE_LABEL } from '../utils/finish-form';

type FinishListProps = {
  finishes: readonly Finish[];
  canEdit: boolean;
  onEdit: (finish: Finish) => void;
  onToggleActive: (finish: Finish) => void;
};

/** 비활성화할 수 없는 이유. 없으면 null (필수 후공정은 비활성화 불가, docs/api.md 9장) */
export function finishDeactivateBlock(finish: Finish): string | null {
  return finish.active && finish.required
    ? '필수 후공정은 비활성화할 수 없어요.'
    : null;
}

export function FinishList({
  finishes,
  canEdit,
  onEdit,
  onToggleActive,
}: Readonly<FinishListProps>) {
  if (finishes.length === 0) {
    return (
      <p className="rounded-card border border-border bg-card p-6 text-body text-muted-foreground">
        등록된 후공정이 없어요.
        {canEdit && ' 후공정 추가 버튼으로 첫 후공정을 등록해주세요.'}
      </p>
    );
  }
  return (
    <ul aria-label="후공정 목록" className="grid gap-3">
      {finishes.map((finish) => {
        const block = finishDeactivateBlock(finish);
        const toggleLabel = finish.active ? '비활성화' : '다시 활성화';
        const perItem = finish.pricingType === 'PER_ITEM';
        return (
          <li
            key={finish.code}
            data-active={finish.active}
            className="grid gap-4 rounded-card border border-border bg-card p-5"
          >
            <div className="flex flex-wrap items-start gap-3">
              <div className="min-w-0">
                <h3 className="text-body font-bold">{finish.name}</h3>
                <p className="font-mono text-caption text-muted-foreground">
                  {finish.code}
                </p>
              </div>
              <div className="ml-auto flex flex-wrap gap-1.5">
                {finish.required && <Badge tone="info">필수</Badge>}
                <Badge tone={finish.active ? 'success' : 'neutral'} icon={null}>
                  {finish.active ? '사용 중' : '비활성'}
                </Badge>
              </div>
            </div>

            <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Spec term="비용 방식">
                {PRICING_TYPE_LABEL[finish.pricingType]}
              </Spec>
              {perItem ? (
                <Spec term="품목당 비용">
                  <Money amount={finish.baseKrw} />
                </Spec>
              ) : (
                <>
                  <Spec term="cm²당 비용">
                    <Money amount={finish.krwPerCm2} />
                  </Spec>
                  <Spec term="오버행 배수">{finish.overhangMultiplier}배</Spec>
                </>
              )}
              <Spec term="추가 납기">
                {finish.leadTimeAddDays === 0
                  ? '없음'
                  : `${finish.leadTimeAddDays}영업일`}
              </Spec>
            </dl>

            {canEdit && (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  aria-label={`편집 ${finish.name}`}
                  onClick={() => onEdit(finish)}
                >
                  편집
                </Button>
                <Button
                  size="sm"
                  variant={finish.active ? 'danger' : 'soft'}
                  disabled={block !== null}
                  aria-label={`${toggleLabel} ${finish.name}`}
                  aria-describedby={block ? `${finish.code}-block` : undefined}
                  onClick={() => onToggleActive(finish)}
                >
                  {toggleLabel}
                </Button>
                {block && (
                  <p
                    id={`${finish.code}-block`}
                    className="text-caption text-muted-foreground"
                  >
                    {block}
                  </p>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Spec({
  term,
  children,
}: Readonly<{ term: string; children: ReactNode }>) {
  return (
    <div>
      <dt className="text-label text-muted-foreground">{term}</dt>
      <dd className="tabular-nums">{children}</dd>
    </div>
  );
}
