'use client';

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { refocusWithin } from '@/lib/focus';
import { RetryAlert } from '@/features/quotes/components/retry-alert';
import type { ModelJob, ModelJobFailure } from '../api/model-jobs-api';
import { canEditValues } from '../utils/job-messages';
import {
  jobAnnouncement,
  jobPhase,
  type JobPhase,
} from '../utils/job-progress';
import { GenFailure } from './gen-failure';
import { GenProgress } from './gen-progress';
import { GenQueue } from './gen-queue';
import { StopJobDialog } from './stop-job-dialog';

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

/** 단계마다 카드 본문: 불러오는 중 · 차례 기다리기 · 만드는 중 · 실패 · 다 만든 결과(children). 그만둔 작업은 비운다 */
function phaseBody({
  job,
  phase,
  loadError,
  now,
  conceptImageUrl,
  onCancel,
  cancelError,
  onRetry,
  retrying,
  retryError,
  onEditValues,
  children,
}: Readonly<{
  job: ModelJob | null;
  phase: JobPhase | null;
  loadError: string | null;
  now: number;
  conceptImageUrl?: string | null;
  onCancel: () => void;
  cancelError: string | null;
  onRetry: () => void;
  retrying: boolean;
  retryError: string | null;
  onEditValues?: () => void;
  children?: ReactNode;
}>): ReactNode {
  if (!job) {
    return (
      !loadError && (
        <p className="py-10 text-center text-label text-muted-foreground">
          진행 상황을 불러오는 중이에요
        </p>
      )
    );
  }
  if (phase === 'queued') {
    return <GenQueue job={job} onCancel={onCancel} cancelError={cancelError} />;
  }
  if (phase === 'running') {
    return (
      <GenProgress
        job={job}
        now={now}
        conceptImageUrl={conceptImageUrl}
        onCancel={onCancel}
        cancelError={cancelError}
      />
    );
  }
  if (phase === 'failed') {
    const failure = job.failure ?? UNKNOWN_FAILURE;
    return (
      <GenFailure
        failure={failure}
        job={job}
        onRetry={onRetry}
        retrying={retrying}
        retryError={retryError}
        onEditValues={canEditValues(failure, job) ? onEditValues : undefined}
      />
    );
  }
  if (phase === 'succeeded') return children;
  return null;
}

/**
 * 02 AI 대화에 놓는 말로 만들기 진행 카드: 차례 기다리기 · 만드는 중 · 실패 (2차 QA 32번, 미리보기 칸은 ShapeLoader).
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
  const rootRef = useRef<HTMLDivElement>(null);
  // '그만 만들기' 확인 창. 차례 기다리기 → 만드는 중으로 바뀌어도 닫히지 않게 카드 밖에 둔다
  const [confirming, setConfirming] = useState(false);
  const stopPhase = phase === 'queued' || phase === 'running' ? phase : null;
  // 닫히는 동안에도 본문이 바뀌지 않게 마지막으로 그만둘 수 있던 단계를 둔다
  const [shownPhase, setShownPhase] = useState(stopPhase ?? 'running');
  if (stopPhase !== null && stopPhase !== shownPhase) setShownPhase(stopPhase);
  // 그만두기가 끝나면 닫는다: 실패면 카드 버튼 위에 문구, 이미 끝난 작업(409)이면 지금 상태로 바뀐다.
  // 그만두면 확인 카드로 돌아가 이 칸이 사라진다
  const [wasCanceling, setWasCanceling] = useState(canceling);
  if (wasCanceling !== canceling) {
    setWasCanceling(canceling);
    if (!canceling) setConfirming(false);
  }
  // 그만두기 전에 다 만들었거나 실패하면 그만둘 것이 없다
  if (confirming && stopPhase === null && !canceling) setConfirming(false);
  const askStop = () => setConfirming(true);

  const body = phaseBody({
    job,
    phase,
    loadError,
    now,
    conceptImageUrl,
    onCancel: askStop,
    cancelError,
    onRetry,
    retrying,
    retryError,
    onEditValues,
    children,
  });

  return (
    <div ref={rootRef} className="grid gap-4">
      <output className="block sr-only">
        {job ? jobAnnouncement(job) : ''}
      </output>
      {/* 다시 할 수 있는 오류: 빨간 상자 없이 빨간 문구와 옆 옅은 파란 작은 버튼 (docs/ui-rules.md 2.3) */}
      {loadError && (
        <div className="mx-auto w-full max-w-md">
          <RetryAlert
            message={loadError}
            actionLabel="다시 불러오기"
            onRetry={onReload}
          />
        </div>
      )}
      {/* 대기 → 만드는 중 → 실패로 바뀔 때 툭 바뀌지 않게 짧게 나타낸다 (움직임 줄이기면 globals.css가 끈다) */}
      <PhaseCard key={phase ?? 'loading'}>{body}</PhaseCard>
      <StopJobDialog
        open={confirming && stopPhase !== null}
        phase={shownPhase}
        canceling={canceling}
        onOpenChange={setConfirming}
        onConfirm={onCancel}
        // 연 카드가 단계가 바뀌어 사라졌으면 지금 카드의 첫 누를 곳으로 (docs/ui-rules.md 10.2)
        onCloseAutoFocus={() => {
          if (rootRef.current) refocusWithin(rootRef.current);
        }}
      />
    </div>
  );
}

/**
 * 단계마다 새로 그리는 카드. 바뀌는 순간 포커스가 카드 안(그만 만들기 등)에 있었으면
 * 새 카드의 첫 누를 곳으로 옮긴다. 그대로 두면 포커스가 문서 밖으로 빠진다 (docs/ui-rules.md 10.2)
 */
function PhaseCard({ children }: Readonly<{ children: ReactNode }>) {
  const ref = useRef<HTMLDivElement>(null);
  // 정리 함수는 DOM에서 빼기 전에 돌아 그때는 아직 포커스가 카드 안에 있다
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    return () => {
      const anchor = root.parentElement;
      if (anchor && root.contains(root.ownerDocument.activeElement))
        refocusWithin(anchor, root.previousElementSibling);
    };
  }, []);
  return (
    <div ref={ref} className="animate-in duration-200 fade-in-0">
      {children}
    </div>
  );
}
