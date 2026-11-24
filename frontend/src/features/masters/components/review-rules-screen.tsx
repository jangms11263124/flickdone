'use client';

import { useState } from 'react';
import { Info } from 'lucide-react';
import { PageHeader } from '@/components/layout/page-header';
import { Button } from '@/components/ui/button';
import { useSession } from '@/features/auth/hooks/use-session';
import { isApiError } from '@/lib/api';
import { formatKstDateTime } from '@/lib/format';
import type { Policy } from '../api/masters-api';
import { usePolicy } from '../hooks/use-policy';
import { DfmDialog } from './dfm-dialog';
import { KeywordsDialog } from './keywords-dialog';
import { ReviewDialog } from './review-dialog';
import {
  ReviewRulesSections,
  type ReviewRulesDialog,
} from './review-rules-sections';

/**
 * 13 검토 조건 · DFM 기준값 (F4-06, S15P31D110-84). 현재 정책(GET /admin/policy)의 검토 조건(REVIEW), 주의 · 금지 키워드(REVIEW),
 * DFM 기준값(DFM)을 보여 주고 ADMIN은 묶음마다 수정해 새 정책 버전으로 저장한다. 저장 1번 = 정책 버전 1개이며 이후 견적 판정에 바로 반영된다.
 * OPERATOR는 조회만 한다(docs/fe/55-backoffice-auth.md). 틀은 단가 정책(S15P31D110-79)과 같다.
 */
export function ReviewRulesScreen() {
  const { user } = useSession();
  const canEdit = user?.role === 'ADMIN';
  const { state, reload, replace } = usePolicy();
  const [dialog, setDialog] = useState<ReviewRulesDialog | null>(null);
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
  const open = (next: ReviewRulesDialog) => {
    setNotice(null);
    setDialog(next);
  };
  const saved = (next: Policy, message: string) => {
    replace(next);
    setDialog(null);
    setNotice(
      `${message} 정책 버전 ${formatKstDateTime(next.version)}으로 저장했고 이후 견적 판정에 바로 반영돼요.`,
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
        title="검토 조건 · DFM 기준값"
        meta={policy && `정책 버전 ${formatKstDateTime(policy.version)}`}
      />
      <div className="grid gap-6 p-4 md:p-8">
        {!canEdit && (
          <p className="flex items-start gap-2 rounded-field bg-secondary px-4 py-3 text-label text-muted-foreground">
            <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            조회만 할 수 있어요. 검토 조건과 DFM 기준값은 관리자만 수정할 수
            있어요.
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
          <p role="status">검토 조건을 불러오는 중이에요.</p>
        )}
        {state.status === 'error' && (
          <div role="alert" className="grid justify-items-start gap-4">
            <p>
              {isApiError(state.error) && state.error.status === 404
                ? '아직 등록된 정책이 없어요.'
                : '검토 조건을 불러오지 못했어요.'}
            </p>
            <Button onClick={reload}>다시 시도</Button>
          </div>
        )}

        {policy && (
          <section aria-label="현재 검토 조건" className="grid gap-6">
            <h2 className="text-body font-bold">현재 검토 조건</h2>
            <ReviewRulesSections
              policy={policy}
              canEdit={canEdit}
              onEdit={open}
            />
          </section>
        )}
      </div>

      {policy && canEdit && dialog === 'REVIEW' && (
        <ReviewDialog policy={policy} {...handlers} />
      )}
      {policy && canEdit && dialog === 'KEYWORDS' && (
        <KeywordsDialog policy={policy} {...handlers} />
      )}
      {policy && canEdit && dialog === 'DFM' && (
        <DfmDialog policy={policy} {...handlers} />
      )}
    </>
  );
}
