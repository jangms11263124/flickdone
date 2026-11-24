'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Info } from 'lucide-react';
import { PageHeader } from '@/components/layout/page-header';
import { Button, buttonVariants } from '@/components/ui/button';
import { useSession } from '@/features/auth/hooks/use-session';
import { isApiError } from '@/lib/api';
import { formatKstDateTime } from '@/lib/format';
import type { Policy } from '../api/masters-api';
import { usePolicy } from '../hooks/use-policy';
import { CalendarDialog } from './calendar-dialog';
import { OrderSettingDialog } from './order-setting-dialog';
import { PricingDialog } from './pricing-dialog';
import { RagDialog } from './rag-dialog';
import { OrderSection, PricingSections } from './pricing-sections';
import { PolicyHistory } from './policy-history';

type OpenDialog = 'PRICING' | 'RAG' | 'CALENDAR' | 'ORDER';

/**
 * 11 단가 정책 (F4-02, S15P31D110-79). 현재 정책(GET /admin/policy)의 견적 단가·판매 조건(PRICING),
 * 이력 보정(RAG), 휴일(CALENDAR), 결제 확인 후 자동 제작 대기(ORDER, S15P31D110-89)를 보여 주고 ADMIN은 묶음마다 수정해 새 정책 버전으로 저장한다.
 * 저장 1번 = 정책 버전 1개이며 저장하면 바로 견적 엔진에 반영된다. OPERATOR는 조회만 한다(docs/fe/55-backoffice-auth.md).
 */
export function PricingScreen() {
  const { user } = useSession();
  const canEdit = user?.role === 'ADMIN';
  const { state, reload, replace } = usePolicy();
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);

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
