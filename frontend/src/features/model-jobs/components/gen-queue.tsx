import { Button } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import type { ModelJob } from '../api/model-jobs-api';
import {
  jobSteps,
  queueWaitMinutes,
  typicalDuration,
} from '../utils/job-progress';
import { GenSteps } from './gen-steps';
import { JobCard, JobCardActions } from './job-card';

/**
 * 차례 기다리기 (와이어프레임 GenQueue). 앞 건수(BE 제안 queueAhead)가 오면 "앞에 2건이 있어요 · 약 4~6분"을 보이고,
 * 없으면 그 줄을 뺀다. '시작된 화면 보기'는 와이어프레임 넘김용이라 두지 않는다(시작하면 화면이 저절로 바뀜)
 */
export function GenQueue({
  job,
  onCancel,
  canceling,
  cancelError,
}: Readonly<{
  job: ModelJob;
  onCancel: () => void;
  canceling: boolean;
  cancelError: string | null;
}>) {
  const duration = typicalDuration(job.kind);
  const ahead = job.queueAhead ?? null;
  const wait = ahead === null ? null : queueWaitMinutes(ahead);
  return (
    <JobCard title="만들 차례를 기다리고 있어요">
      {ahead === null ? (
        <p className="text-label text-muted-foreground">
          시작하면 보통 {duration} 걸려요
        </p>
      ) : (
        // 카드 안에 테두리를 또 두르지 않고 옅은 바탕으로만 묶는다
        <div className="grid gap-0.5 rounded-card bg-secondary px-4 py-3">
          <p className="text-body font-semibold">
            {ahead > 0 ? `앞에 ${ahead}건이 있어요` : '곧 시작해요'}
          </p>
          <p className="text-caption text-muted-foreground">
            {wait && `내 차례까지 약 ${wait[0]}~${wait[1]}분 · `}시작하면 보통{' '}
            {duration}
          </p>
        </div>
      )}
      <GenSteps steps={jobSteps(job)} className="opacity-80" />
      <p className="text-caption text-muted-foreground">
        <Sentences text="창을 닫거나 다른 모델 조건을 골라도 순서는 그대로예요. 다 만들면 모델 칩에 표시하고 알려드려요." />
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
