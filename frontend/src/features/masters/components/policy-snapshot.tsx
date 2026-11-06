'use client';

import type { ReactNode } from 'react';
import { formatMoney } from '@/lib/format';
import type { PolicyVersion } from '../api/policy-history-api';
import { percentText } from '../utils/number-input';
import { MaterialList } from './material-list';
import { FinishList } from './finish-list';
import { MachineList } from './machine-list';
import { PricingSections } from './pricing-sections';

const readOnly = () => {};

/** 과거 데이터에 현재 마스터 이름·단가를 섞지 않고 선택 버전의 전체 스냅샷만 표시한다. */
export function PolicySnapshot({
  policy,
}: Readonly<{ policy: PolicyVersion }>) {
  const { REVIEW: review, DFM: dfm, ORDER: order } = policy.settings;
  const rules: [string, ReactNode][] = [
    ['검토 기준 견적 금액', formatMoney(review.quote_total_krw_gte)],
    ['검토 기준 품목 수량', `${review.item_quantity_gte}개`],
    ['되물음 최대 횟수', `${review.ai_clarification_max_rounds}회`],
    ['레진 탱크 용량', `${review.resin_tank_mm3.toLocaleString('ko-KR')} mm³`],
    ['주의 키워드', review.keywords.join(', ') || '없음'],
    ['금지 키워드', review.prohibited_keywords.join(', ') || '없음'],
    ['회신 목표', `${review.reply_target_business_hours}영업시간`],
    ['치수 허용 비율', `${percentText(review.dimension_tolerance)}%`],
    ['DFM 최소 벽 두께', `${dfm.min_wall_fail_mm} mm`],
    ['DFM 미세 형상 주의 기준', `${dfm.min_feature_warn_mm} mm`],
    ['DFM 오버행 주의 비율', `${percentText(dfm.overhang_warn_ratio)}%`],
    [
      '결제 확인 후 자동 제작 대기',
      order.auto_queue_on_paid ? '사용' : '사용 안 함',
    ],
  ];
  return (
    <div className="grid min-w-0 gap-5">
      <PricingSections policy={policy} />
      <SnapshotGroup title={`재질 ${policy.materials.length}개`}>
        <MaterialList
          materials={policy.materials}
          finishes={policy.finishes}
          canEdit={false}
          onEdit={readOnly}
          onToggleActive={readOnly}
        />
      </SnapshotGroup>
      <SnapshotGroup title={`후공정 ${policy.finishes.length}개`}>
        <FinishList
          finishes={policy.finishes}
          canEdit={false}
          onEdit={readOnly}
          onToggleActive={readOnly}
        />
      </SnapshotGroup>
      <SnapshotGroup title={`장비 ${policy.machineProfiles.length}개`}>
        <MachineList
          policy={policy}
          canEdit={false}
          onEdit={readOnly}
          onToggleActive={readOnly}
        />
      </SnapshotGroup>
      <SnapshotGroup title="검토 조건 · DFM · 주문 설정">
        <dl className="grid gap-3 sm:grid-cols-2">
          {rules.map(([term, value]) => (
            <div key={term} className="min-w-0 break-words">
              <dt className="text-label text-muted-foreground">{term}</dt>
              <dd className="tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      </SnapshotGroup>
    </div>
  );
}

function SnapshotGroup({
  title,
  children,
}: Readonly<{ title: string; children: ReactNode }>) {
  return (
    <details className="min-w-0 rounded-card border border-border bg-card p-5">
      <summary className="cursor-pointer text-body font-bold">{title}</summary>
      <div className="mt-4">{children}</div>
    </details>
  );
}
