'use client';

import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { isApiError } from '@/lib/api';
import { formatKstDateTime } from '@/lib/format';
import type { PolicyVersion } from '../api/policy-history-api';
import {
  usePolicyVersions,
  usePolicyVersion,
} from '../hooks/use-policy-history';
import { PolicySnapshot } from './policy-snapshot';

function throwAuthError(error: unknown) {
  if (isApiError(error) && (error.status === 401 || error.status === 403))
    throw error;
}

export function PolicyHistory() {
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string | null>(null);
  const { state, reload } = usePolicyVersions(page);
  if (state.status === 'error') throwAuthError(state.error);
  const goTo = (next: number) => {
    setSelected(null);
    setPage(next);
  };
  const refresh = () => {
    setSelected(null);
    setPage(1);
    reload();
  };
  return (
    <section
      id="policy-history"
      aria-label="정책 버전 이력"
      className="grid min-w-0 gap-5 rounded-card border border-border p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-body font-bold">정책 버전 이력</h2>
          <p className="text-label text-muted-foreground">
            최신순으로 표시해요. 선택한 버전은 조회만 할 수 있어요.
          </p>
        </div>
        <Button
          size="sm"
          disabled={state.status === 'loading'}
          onClick={refresh}
        >
          이력 새로고침
        </Button>
      </div>
      {state.status === 'loading' && (
        <output className="block">정책 버전 이력을 불러오는 중이에요.</output>
      )}
      {state.status === 'error' && (
        <div role="alert" className="grid justify-items-start gap-3">
          <p>정책 버전 이력을 불러오지 못했어요.</p>
          <Button onClick={reload}>이력 다시 시도</Button>
        </div>
      )}
      {state.status === 'ready' && (
        <>
          {state.data.items.length === 0 ? (
            <p>등록된 정책 버전이 없어요.</p>
          ) : (
            <ul aria-label="정책 버전 목록" className="grid gap-3">
              {state.data.items.map((item) => (
                <li
                  key={item.version}
                  className="grid min-w-0 gap-2 rounded-field bg-secondary p-4"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <Status status={item.status} />
                    <span className="break-all font-mono text-caption">
                      {item.version}
                    </span>
                  </div>
                  <p className="text-label text-muted-foreground">
                    적용 시각 {formatKstDateTime(item.effectiveFrom)} · 변경자{' '}
                    {item.publishedBy?.name ?? '정보 없음'}
                  </p>
                  <p className="whitespace-pre-wrap break-words text-label">
                    {item.changeNote || '변경 사유 없음'}
                  </p>
                  <Button
                    size="sm"
                    className="w-fit max-w-full whitespace-normal break-all text-left"
                    aria-pressed={selected === item.version}
                    aria-controls="policy-version-detail"
                    onClick={() => setSelected(item.version)}
                  >
                    {item.version} 상세 보기
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <nav
            aria-label="정책 이력 페이지 이동"
            className="flex flex-wrap items-center justify-center gap-3"
          >
            <Button
              size="sm"
              disabled={page <= 1}
              onClick={() => goTo(page - 1)}
            >
              이전 이력 페이지
            </Button>
            <span className="text-label tabular-nums">
              {page} /{' '}
              {Math.max(1, Math.ceil(state.data.total / state.data.size))}{' '}
              페이지 · 총 {state.data.total}개
            </span>
            <Button
              size="sm"
              disabled={page * state.data.size >= state.data.total}
              onClick={() => goTo(page + 1)}
            >
              다음 이력 페이지
            </Button>
          </nav>
        </>
      )}
      {selected && <PolicyVersionDetail key={selected} version={selected} />}
    </section>
  );
}

function Status({ status }: Readonly<{ status: PolicyVersion['status'] }>) {
  return (
    <Badge tone={status === 'ACTIVE' ? 'success' : 'neutral'}>
      {status === 'ACTIVE' ? '현재 정책' : '과거 정책'}
    </Badge>
  );
}

function PolicyVersionDetail({ version }: Readonly<{ version: string }>) {
  const { state, reload } = usePolicyVersion(version);
  if (state.status === 'error') throwAuthError(state.error);
  return (
    <section
      id="policy-version-detail"
      aria-label="선택 버전 스냅샷"
      className="grid min-w-0 gap-4 border-t border-border pt-5"
    >
      <h3 className="break-all text-body font-bold">버전 {version}</h3>
      {state.status === 'loading' && (
        <output className="block">선택한 정책 버전을 불러오는 중이에요.</output>
      )}
      {state.status === 'error' && (
        <div role="alert" className="grid justify-items-start gap-3">
          <p>
            {isApiError(state.error) && state.error.status === 404
              ? '선택한 정책 버전을 찾을 수 없어요.'
              : '선택한 정책 버전을 불러오지 못했어요.'}
          </p>
          <Button onClick={reload}>선택 버전 다시 시도</Button>
        </div>
      )}
      {state.status === 'ready' && (
        <>
          <div className="flex flex-wrap gap-2">
            <Status status={state.data.status} />
            <Badge>읽기 전용</Badge>
          </div>
          <p className="text-label text-muted-foreground">
            적용 시각 {formatKstDateTime(state.data.effectiveFrom)}. 이 버전의
            값만 보여드려요. 현재 설정은 이력 밖의 설정 영역에서 별도로 수정할
            수 있어요.
          </p>
          <p className="whitespace-pre-wrap break-words text-label">
            변경 사유: {state.data.changeNote || '없음'}
          </p>
          <PolicySnapshot policy={state.data} />
        </>
      )}
    </section>
  );
}
