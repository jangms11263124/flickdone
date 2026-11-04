import { Button } from '@/components/ui/button';
import type { ModelJob } from '../api/model-jobs-api';
import {
  elapsedSeconds,
  formatElapsed,
  isTakingLong,
  jobSteps,
  stepProgress,
  typicalDuration,
} from '../utils/job-progress';
import { GenSteps } from './gen-steps';
import { JobCard, JobCardActions } from './job-card';

/**
 * 만드는 중 (와이어프레임 GenProgress). 먼저 그린 그림(concept.png)은 주소가 올 때만 보인다
 * (미리보기 주소 API는 S15P31D110-175, 만드는 도중에 올릴지는 BE · AI 요청).
 * '다 만든 화면 보기'는 와이어프레임 넘김용이라 두지 않는다(다 만들면 화면이 저절로 바뀜).
 * 보통 걸리는 시간을 넘기면 "보통 2~3분" 대신 "조금 더 걸리고 있어요"를 보인다
 */
export function GenProgress({
  job,
  now,
  conceptImageUrl,
  onCancel,
  canceling,
  cancelError,
}: Readonly<{
  job: ModelJob;
  /** 지금 시각(ms). 부모가 1초마다 바꿔 경과 시간을 다시 그린다 */
  now: number;
  conceptImageUrl?: string | null;
  onCancel: () => void;
  canceling: boolean;
  cancelError: string | null;
}>) {
  const steps = jobSteps(job);
  const progress = Math.round(stepProgress(steps) * 100);
  const elapsed = elapsedSeconds(job, now);
  return (
    <JobCard
      title="모양을 만들고 있어요"
      media={
        conceptImageUrl ? (
          <figure className="mx-auto grid w-full max-w-40 gap-2 text-center sm:max-w-none">
            {/* 서명 URL이라 next/image 최적화를 거치지 않는다 */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={conceptImageUrl}
              alt="AI가 먼저 그린 그림"
              className="aspect-square w-full rounded-card bg-canvas object-contain"
            />
            <figcaption className="text-caption text-muted-foreground">
              먼저 그린 그림
            </figcaption>
          </figure>
        ) : undefined
      }
    >
      <GenSteps steps={steps} />
      <div className="grid gap-1.5">
        <div
          aria-hidden="true"
          className="h-1.5 overflow-hidden rounded-full bg-secondary"
        >
          <div
            className="h-full rounded-full bg-primary transition-[width]"
            style={{ width: `${progress}%` }}
          />
        </div>
        <p className="flex justify-between gap-3 text-caption text-muted-foreground tabular-nums">
          <span>{formatElapsed(elapsed)} 지남</span>
          <span>
            {isTakingLong(job.kind, elapsed)
              ? '조금 더 걸리고 있어요'
              : `보통 ${typicalDuration(job.kind)}`}
          </span>
        </p>
      </div>
      <p className="text-caption text-muted-foreground">
        창을 닫거나 다른 모델 조건을 골라도 계속 만들어요.
      </p>
      <JobCardActions error={cancelError}>
        <Button
          onClick={onCancel}
          loading={canceling}
          loadingText="그만두는 중"
        >
          그만 만들기
        </Button>
      </JobCardActions>
    </JobCard>
  );
}
