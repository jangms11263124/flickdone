'use client';

import { Info } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { isApiError } from '@/lib/api';
import type { PolicyState } from '../hooks/use-policy';

/**
 * 정책 화면 위쪽 안내: 조회 전용 안내, 저장 결과, 불러오는 중, 불러오기 실패(다시 시도).
 * 화면마다 대상 이름만 다르다.
 */
export function PolicyScreenNotices({
  canEdit,
  readOnlyText,
  notice,
  state,
  loadingText,
  errorText,
  onRetry,
}: Readonly<{
  canEdit: boolean;
  /** 조회만 할 수 있을 때 보이는 안내 */
  readOnlyText: string;
  notice: string | null;
  state: PolicyState;
  loadingText: string;
  /** 정책이 없는(404) 경우가 아닌 불러오기 실패 안내 */
  errorText: string;
  onRetry: () => void;
}>) {
  return (
    <>
      {!canEdit && (
        <p className="flex items-start gap-2 rounded-field bg-secondary px-4 py-3 text-label text-muted-foreground">
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {readOnlyText}
        </p>
      )}
      {notice && (
        <output className="block rounded-field bg-success-bg px-4 py-3 text-label text-success">
          {notice}
        </output>
      )}

      {state.status === 'loading' && (
        <output className="block">{loadingText}</output>
      )}
      {state.status === 'error' && (
        <div role="alert" className="grid justify-items-start gap-4">
          <p>
            {isApiError(state.error) && state.error.status === 404
              ? '아직 등록된 정책이 없어요.'
              : errorText}
          </p>
          <Button onClick={onRetry}>다시 시도</Button>
        </div>
      )}
    </>
  );
}
