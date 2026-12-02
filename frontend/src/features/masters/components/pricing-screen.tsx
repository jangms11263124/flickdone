'use client';

import { useState } from 'react';
import Link from 'next/link';
import { PageHeader } from '@/components/layout/page-header';
import { Button, buttonVariants } from '@/components/ui/button';
import { formatKstDateTime } from '@/lib/format';
import { throwIfAuthError, usePolicyScreen } from '../hooks/use-policy-screen';
import { CalendarDialog } from './calendar-dialog';
import { OrderSettingDialog } from './order-setting-dialog';
import { PricingDialog } from './pricing-dialog';
import { RagDialog } from './rag-dialog';
import { OrderSection, PricingSections } from './pricing-sections';
import { PolicyHistory } from './policy-history';
import { PolicyScreenNotices } from './policy-screen-notices';

type OpenDialog = 'PRICING' | 'RAG' | 'CALENDAR' | 'ORDER';

/**
 * 11 단가 정책 (F4-02, S15P31D110-79). 현재 정책(GET /admin/policy)의 견적 단가·판매 조건(PRICING),
 * 이력 보정(RAG), 휴일(CALENDAR), 결제 확인 후 자동 제작 대기(ORDER, S15P31D110-89)를 보여 주고 ADMIN은 묶음마다 수정해 새 정책 버전으로 저장한다.
 * 저장 1번 = 정책 버전 1개이며 저장하면 바로 견적 엔진에 반영된다. OPERATOR는 조회만 한다(docs/fe/55-backoffice-auth.md).
 */
export function PricingScreen() {
  const { canEdit, state, reload, policy, dialog, notice, open, handlers } =
    usePolicyScreen<OpenDialog>('바로 견적에 반영돼요.');
  const [historyOpen, setHistoryOpen] = useState(false);
  throwIfAuthError(state);

  return (
    <>
      <PageHeader
        title="단가 정책"
        meta={policy && `정책 버전 ${formatKstDateTime(policy.version)}`}
      />
      <div className="grid gap-6 p-4 md:p-8">
        <div className="flex flex-wrap justify-end gap-3">
          <Link href="/backoffice/admin/masters" className={buttonVariants()}>
            재질 · 후공정 · 장비 관리
          </Link>
          <Button
            aria-expanded={historyOpen}
            aria-controls="policy-history"
            onClick={() => setHistoryOpen((value) => !value)}
          >
            {historyOpen ? '정책 버전 이력 닫기' : '정책 버전 이력'}
          </Button>
        </div>
        <PolicyScreenNotices
          canEdit={canEdit}
          readOnlyText="조회만 할 수 있어요. 단가 정책은 관리자만 수정할 수 있어요."
          notice={notice}
          state={state}
          loadingText="단가 정책을 불러오는 중이에요."
          errorText="단가 정책을 불러오지 못했어요."
          onRetry={reload}
        />

        {historyOpen && <PolicyHistory key={policy?.version ?? 'no-policy'} />}
        {policy && (
          <section aria-label="현재 정책 설정" className="grid gap-6">
            <h2 className="text-body font-bold">현재 정책 설정</h2>
            <PricingSections policy={policy} canEdit={canEdit} onEdit={open} />
            <OrderSection
              policy={policy}
              canEdit={canEdit}
              onEdit={() => open('ORDER')}
            />
          </section>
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
      {policy && canEdit && dialog === 'ORDER' && (
        <OrderSettingDialog policy={policy} {...handlers} />
      )}
    </>
  );
}
