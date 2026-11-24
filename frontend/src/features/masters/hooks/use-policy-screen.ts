'use client';

import { useState } from 'react';
import { useSession } from '@/features/auth/hooks/use-session';
import { isApiError } from '@/lib/api';
import { formatKstDateTime } from '@/lib/format';
import type { Policy } from '../api/masters-api';
import { usePolicy, type PolicyState } from './use-policy';

/**
 * 정책 화면(재질 · 후공정 · 장비, 단가 정책, 검토 조건) 공통 상태. 현재 정책을 불러오고,
 * 대화상자 하나를 열고 닫으며 저장 · 버전 충돌 결과를 화면 위 안내로 보인다. ADMIN만 고칠 수 있다.
 * @param appliedText 저장 안내 끝에 붙일 반영 시점 문구
 */
export function usePolicyScreen<D>(appliedText: string) {
  const { user } = useSession();
  const canEdit = user?.role === 'ADMIN';
  const { state, reload, replace } = usePolicy();
  const [dialog, setDialog] = useState<D | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const policy = state.status === 'ready' ? state.policy : null;
  const open = (next: D) => {
    setNotice(null);
    setDialog(next);
  };
  const saved = (next: Policy, message: string) => {
    replace(next);
    setDialog(null);
    setNotice(
      `${message} 정책 버전 ${formatKstDateTime(next.version)}으로 저장했고 ${appliedText}`,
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
  return { canEdit, state, reload, policy, dialog, notice, open, handlers };
}

/** 401·403은 백오피스 오류 화면(error.tsx)이 안내한다. 이벤트 밖(렌더)에서 던져야 오류 경계가 받는다 */
export function throwIfAuthError(state: PolicyState): void {
  if (
    state.status === 'error' &&
    isApiError(state.error) &&
    (state.error.status === 401 || state.error.status === 403)
  ) {
    throw state.error;
  }
}
