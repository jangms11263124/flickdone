'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import type { ModelJob, ModelJobFailure } from '../api/model-jobs-api';
import { canEditValues } from '../utils/job-messages';
import { jobAnnouncement, jobPhase } from '../utils/job-progress';
import { GenFailure } from './gen-failure';
import { GenProgress } from './gen-progress';
import { GenQueue } from './gen-queue';

/** 실패했는데 까닭이 없을 때. 다시 할 수 있는지 모르므로 버튼 없이 안내만 둔다 */
const UNKNOWN_FAILURE: ModelJobFailure = {
  code: 'UNKNOWN',
  message: '',
  retryable: false,
  details: {},
};

/** 만드는 동안 1초마다 지금 시각을 바꿔 경과 시간을 다시 그린다 */
function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    // 막 시작했을 때 마운트 때의 시각으로 재지 않게 바로 한 번 바꾼다
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [active]);
  return now;
}

/**
 * 02 모델 자리에 놓는 말로 만들기 진행: 차례 기다리기 · 만드는 중 · 실패.
 * 다 만든 결과(children)는 GenResultStage(처음 모양 · 수정 N 보기)를 넘긴다. 그만둔 작업은 아무것도 보이지 않는다(확인 카드로 돌아감).
 * 상태가 바뀌면 화면 읽기 프로그램에 한 줄로 알린다(경과 시간처럼 자주 바뀌는 값은 알리지 않는다)
 */
export function ModelJobPanel({
  job,
  loadError,
  onReload,
  conceptImageUrl,
  onCancel,
  canceling,
  cancelError,
  onRetry,
  retrying,
  retryError,
  onEditValues,
  children,
}: Readonly<{
  job: ModelJob | null;
  /** 조회 · 연결 오류 (useModelJob error) */
  loadError: string | null;
  onReload: () => void;
  conceptImageUrl?: string | null;
  onCancel: () => void;
  canceling: boolean;
  cancelError: string | null;
  onRetry: () => void;
  retrying: boolean;
  retryError: string | null;
  /** 치수 때문에 실패했을 때 확인 카드로 돌아가기 (useTextToModel.editValues) */
  onEditValues?: () => void;
  /** 다 만들었을 때 보일 결과 */
  children?: ReactNode;
}>) {
  const phase = job ? jobPhase(job) : null;
  const now = useNow(phase === 'running');

  let body: ReactNode = null;
  if (!job) {
    body = !loadError && (
      <p className="py-10 text-center text-label text-muted-foreground">
        진행 상황을 불러오는 중이에요
      </p>
    );
  } else if (phase === 'queued') {
    body = (
      <GenQueue
        job={job}
        onCancel={onCancel}
        canceling={canceling}
        cancelError={cancelError}
      />
    );
  } else if (phase === 'running') {
    body = (
      <GenProgress
        job={job}
        now={now}
        conceptImageUrl={conceptImageUrl}
        onCancel={onCancel}
        canceling={canceling}
        cancelError={cancelError}
      />
    );
  } else if (phase === 'failed') {
    const failure = job.failure ?? UNKNOWN_FAILURE;
    body = (
      <GenFailure
        failure={failure}
        onRetry={onRetry}
        retrying={retrying}
        retryError={retryError}
        onEditValues={canEditValues(failure, job) ? onEditValues : undefined}
      />
    );
  } else if (phase === 'succeeded') {
    body = children;
  }

  return (
    <div className="grid gap-4">
      <p role="status" className="sr-only">
        {job ? jobAnnouncement(job) : ''}
      </p>
      {loadError && (
        <div
          role="alert"
          className="mx-auto flex w-full max-w-md flex-wrap items-center justify-between gap-3 rounded-card bg-danger-bg p-3"
        >
          <p className="text-label text-danger">
            <Sentences text={loadError} />
          </p>
          <Button onClick={onReload}>다시 불러오기</Button>
        </div>
      )}
      {/* 대기 → 만드는 중 → 실패로 바뀔 때 툭 바뀌지 않게 짧게 나타낸다 (움직임 줄이기면 globals.css가 끈다) */}
      <div
        key={phase ?? 'loading'}
        className="animate-in duration-200 fade-in-0"
      >
        {body}
      </div>
    </div>
  );
}
