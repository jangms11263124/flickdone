'use client';

import { PageHeader } from '@/components/layout/page-header';
import { formatKstDateTime } from '@/lib/format';
import { throwIfAuthError, usePolicyScreen } from '../hooks/use-policy-screen';
import { DfmDialog } from './dfm-dialog';
import { KeywordsDialog } from './keywords-dialog';
import { PolicyScreenNotices } from './policy-screen-notices';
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
  const { canEdit, state, reload, policy, dialog, notice, open, handlers } =
    usePolicyScreen<ReviewRulesDialog>('이후 견적 판정에 바로 반영돼요.');
  throwIfAuthError(state);

  return (
    <>
      <PageHeader
        title="검토 조건 · DFM 기준값"
        meta={policy && `정책 버전 ${formatKstDateTime(policy.version)}`}
      />
      <div className="grid gap-6 p-4 md:p-8">
        <PolicyScreenNotices
          canEdit={canEdit}
          readOnlyText="조회만 할 수 있어요. 검토 조건과 DFM 기준값은 관리자만 수정할 수 있어요."
          notice={notice}
          state={state}
          loadingText="검토 조건을 불러오는 중이에요."
          errorText="검토 조건을 불러오지 못했어요."
          onRetry={reload}
        />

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
