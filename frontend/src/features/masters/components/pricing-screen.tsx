'use client';

import { useState, type ReactNode } from 'react';
import { Info } from 'lucide-react';
import { PageHeader } from '@/components/layout/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Money } from '@/components/ui/amount';
import { useSession } from '@/features/auth/hooks/use-session';
import { isApiError } from '@/lib/api';
import { formatKstDateTime } from '@/lib/format';
import type { Policy } from '../api/masters-api';
import { usePolicy } from '../hooks/use-policy';
import { sortDates } from '../utils/calendar-form';
import { percentText } from '../utils/number-input';
import { CalendarDialog } from './calendar-dialog';
import { PricingDialog } from './pricing-dialog';
import { RagDialog } from './rag-dialog';

type OpenDialog = 'PRICING' | 'RAG' | 'CALENDAR';

/**
 * 11 단가 정책 (F4-02, S15P31D110-79). 현재 정책(GET /admin/policy)의 견적 단가·판매 조건(PRICING),
 * 이력 보정(RAG), 휴일(CALENDAR)을 보여 주고 ADMIN은 묶음마다 수정해 새 정책 버전으로 저장한다.
 * 저장 1번 = 정책 버전 1개이며 저장하면 바로 견적 엔진에 반영된다. OPERATOR는 조회만 한다(docs/55-backoffice-auth.md).
 */
export function PricingScreen() {
  const { user } = useSession();
  const canEdit = user?.role === 'ADMIN';
  const { state, reload, replace } = usePolicy();
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 401·403은 백오피스 오류 화면(error.tsx)이 안내한다. 이벤트 밖(렌더)에서 던져야 오류 경계가 받는다
  if (
    state.status === 'error' &&
    isApiError(state.error) &&
    (state.error.status === 401 || state.error.status === 403)
  ) {
    throw state.error;
  }

  const policy = state.status === 'ready' ? state.policy : null;
  const open = (next: OpenDialog) => {
    setNotice(null);
    setDialog(next);
  };
  const saved = (next: Policy, message: string) => {
    replace(next);
    setDialog(null);
    setNotice(
      `${message} 정책 버전 ${formatKstDateTime(next.version)}으로 저장했고 바로 견적에 반영돼요.`,
    );
  };
  const conflict = () => {
    setDialog(null);
    setNotice(
      '최신 정책을 다시 불러왔어요. 바뀐 내용을 확인한 뒤 다시 저장해주세요.',
    );
    reload();
  };
  const handlers = {
    onClose: () => setDialog(null),
    onSaved: saved,
    onConflict: conflict,
  };

  return (
    <>
      <PageHeader
        title="단가 정책"
        meta={policy && `정책 버전 ${formatKstDateTime(policy.version)}`}
      />
      <div className="grid gap-6 p-4 md:p-8">
        {!canEdit && (
          <p className="flex items-start gap-2 rounded-field bg-secondary px-4 py-3 text-label text-muted-foreground">
            <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            조회만 할 수 있어요. 단가 정책은 관리자만 수정할 수 있어요.
          </p>
        )}
        {notice && (
          <p
            role="status"
            className="rounded-field bg-success-bg px-4 py-3 text-label text-success"
          >
            {notice}
          </p>
        )}

        {state.status === 'loading' && (
          <p role="status">단가 정책을 불러오는 중이에요.</p>
        )}
        {state.status === 'error' && (
          <div role="alert" className="grid justify-items-start gap-4">
            <p>
              {isApiError(state.error) && state.error.status === 404
                ? '아직 등록된 정책이 없어요.'
                : '단가 정책을 불러오지 못했어요.'}
            </p>
            <Button onClick={reload}>다시 시도</Button>
          </div>
        )}

        {policy && (
          <>
            <PricingSection
              policy={policy}
              canEdit={canEdit}
              onEdit={() => open('PRICING')}
            />
            <RagSection
              policy={policy}
              canEdit={canEdit}
              onEdit={() => open('RAG')}
            />
            <CalendarSection
              policy={policy}
              canEdit={canEdit}
              onEdit={() => open('CALENDAR')}
            />
          </>
        )}
      </div>

      {policy && canEdit && dialog === 'PRICING' && (
        <PricingDialog policy={policy} {...handlers} />
      )}
      {policy && canEdit && dialog === 'RAG' && (
        <RagDialog policy={policy} {...handlers} />
      )}
      {policy && canEdit && dialog === 'CALENDAR' && (
        <CalendarDialog policy={policy} {...handlers} />
      )}
    </>
  );
}

type SectionProps = Readonly<{
  policy: Policy;
  canEdit: boolean;
  onEdit: () => void;
}>;

function Section({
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
        <Spec term="최소 주문 금액">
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
