'use client';

import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Money } from '@/components/ui/amount';
import type { Policy } from '../api/masters-api';
import { sortDates } from '../utils/calendar-form';
import { percentText } from '../utils/number-input';
import { AutoQueueConditions } from './auto-queue-conditions';

export function PricingSections({
  policy,
  canEdit = false,
  onEdit = () => {},
}: Readonly<{
  policy: Policy;
  canEdit?: boolean;
  onEdit?: (key: 'PRICING' | 'RAG' | 'CALENDAR') => void;
}>) {
  return (
    <>
      <PricingSection
        policy={policy}
        canEdit={canEdit}
        onEdit={() => onEdit('PRICING')}
      />
      <RagSection
        policy={policy}
        canEdit={canEdit}
        onEdit={() => onEdit('RAG')}
      />
      <CalendarSection
        policy={policy}
        canEdit={canEdit}
        onEdit={() => onEdit('CALENDAR')}
      />
    </>
  );
}
type SectionProps = Readonly<{
  policy: Policy;
  canEdit: boolean;
  onEdit: () => void;
}>;

export function Section({
  title,
  description,
  canEdit,
  editLabel,
  onEdit,
  children,
}: Readonly<{
  title: string;
  description: string;
  canEdit: boolean;
  editLabel: string;
  onEdit: () => void;
  children: ReactNode;
}>) {
  return (
    <section
      aria-label={title}
      className="grid gap-4 rounded-card border border-border bg-card p-5"
    >
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-body font-bold">{title}</h2>
          <p className="text-label text-muted-foreground">{description}</p>
        </div>
        {canEdit && (
          <Button size="sm" aria-label={editLabel} onClick={onEdit}>
            수정
          </Button>
        )}
      </div>
      {children}
    </section>
  );
}

export function Spec({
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

function PricingSection({ policy, canEdit, onEdit }: SectionProps) {
  const pricing = policy.settings.PRICING;
  const machine = policy.machineProfiles.find(
    (m) => m.code === pricing.default_machine_code,
  );
  const discounts = [...pricing.quantity_discounts].sort(
    (a, b) => a.min_qty - b.min_qty,
  );
  return (
    <Section
      title="견적 단가 · 판매 조건"
      description="견적 금액을 계산할 때 쓰는 마진, 부가세, 최소 주문 금액, 납기 기준이에요."
      canEdit={canEdit}
      editLabel="견적 단가 · 판매 조건 수정"
      onEdit={onEdit}
    >
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Spec term="마진율">{percentText(pricing.margin_rate)}%</Spec>
        <Spec term="부가세율">{percentText(pricing.vat_rate)}%</Spec>
        <Spec term="최소 주문 금액 (부가세 포함)">
          <Money amount={pricing.minimum_order_krw} />
        </Spec>
        <Spec term="금액 반올림 단위">
          <Money amount={pricing.rounding_unit_krw} />
        </Spec>
        <Spec term="견적 유효기간">{pricing.quote_validity_days}일</Spec>
        <Spec term="기본 납기">
          {pricing.standard_lead_time_business_days}영업일
        </Spec>
        <Spec term="동시 적재 간격">{pricing.nesting_gap_mm}mm</Spec>
        <Spec term="기본 장비">
          {machine ? machine.name : pricing.default_machine_code}
          {machine && !machine.active && <Badge className="ml-2">비활성</Badge>}
        </Spec>
        <div className="sm:col-span-2 lg:col-span-4">
          <dt className="text-label text-muted-foreground">수량 할인</dt>
          <dd>
            {discounts.length === 0 ? (
              <span className="text-label text-muted-foreground">없음</span>
            ) : (
              <ul className="flex flex-wrap gap-x-4 gap-y-1">
                {discounts.map((row) => (
                  <li key={row.min_qty} className="tabular-nums">
                    {row.min_qty}개 이상 ·{' '}
                    {row.rate >= 1
                      ? '할인 없음'
                      : `${percentText(1 - row.rate)}% 할인`}
                  </li>
                ))}
              </ul>
            )}
          </dd>
        </div>
      </dl>
    </Section>
  );
}

function RagSection({ policy, canEdit, onEdit }: SectionProps) {
  const rag = policy.settings.RAG;
  return (
    <Section
      title="이력 보정"
      description="비슷한 과거 출력 이력으로 재료량과 출력 시간을 보정하는 기준이에요."
      canEdit={canEdit}
      editLabel="이력 보정 수정"
      onEdit={onEdit}
    >
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Spec term="참고할 이력 수">{rag.top_k}건</Spec>
        <Spec term="보정 계수 하한">{rag.clamp_min}</Spec>
        <Spec term="보정 계수 상한">{rag.clamp_max}</Spec>
        <Spec term="이력이 없을 때 계수">{rag.default_when_no_match}</Spec>
      </dl>
    </Section>
  );
}

function CalendarSection({ policy, canEdit, onEdit }: SectionProps) {
  const holidays = sortDates(policy.settings.CALENDAR.holidays);
  return (
    <Section
      title="휴일"
      description="납기 계산에서 영업일로 세지 않는 날짜예요. 주말은 따로 등록하지 않아도 빠져요."
      canEdit={canEdit}
      editLabel="휴일 수정"
      onEdit={onEdit}
    >
      {holidays.length === 0 ? (
        <p className="text-label text-muted-foreground">
          등록된 휴일이 없어요.
        </p>
      ) : (
        <ul aria-label="등록된 휴일" className="flex flex-wrap gap-1.5">
          {holidays.map((date) => (
            <li key={date}>
              <Badge className="tabular-nums">{date}</Badge>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

/**
 * 결제 확인 후 자동 제작 대기(ORDER) 카드 (S15P31D110-89). 단가 정책 화면에서만 그린다.
 * 정책 버전 이력의 읽기 전용 스냅샷은 PricingSections를 다시 쓰지만 ORDER는 스냅샷의 설정 표에 이미 있어 여기 넣지 않는다.
 */
export function OrderSection({ policy, canEdit, onEdit }: SectionProps) {
  const enabled = policy.settings.ORDER.auto_queue_on_paid;
  return (
    <Section
      title="결제 확인 후 자동 제작 대기"
      description="주문 대금 입금을 확인할 때 조건에 맞는 주문을 운영자가 따로 넘기지 않아도 제작 대기로 넘기는 설정이에요."
      canEdit={canEdit}
      editLabel="결제 확인 후 자동 제작 대기 수정"
      onEdit={onEdit}
    >
      <dl className="grid gap-3">
        <Spec term="자동 제작 대기">
          <Badge tone={enabled ? 'success' : undefined}>
            {enabled ? '사용' : '사용 안 함'}
          </Badge>
        </Spec>
      </dl>
      <div className="grid gap-1">
        <p className="text-label text-muted-foreground">
          {enabled
            ? '아래 조건에 모두 맞는 주문은 입금 확인 때 자동으로 제작 대기로 넘어가요. 그 밖의 주문은 운영자가 직접 넘겨요.'
            : '모든 주문을 운영자가 직접 제작 대기로 넘겨요. 켜면 아래 조건에 맞는 주문은 입금 확인 때 자동으로 넘어가요.'}
        </p>
        <AutoQueueConditions />
      </div>
    </Section>
  );
}
