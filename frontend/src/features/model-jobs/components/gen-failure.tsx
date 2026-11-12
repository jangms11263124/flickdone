import { Button } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import type { ModelJob, ModelJobFailure } from '../api/model-jobs-api';
import { failureCopy } from '../utils/job-messages';
import { JobCard, JobCardActions } from './job-card';

/**
 * 만들지 못함 (와이어프레임에 없음, 2026-11-03 민석 결정: 만드는 중 카드 자리). 실패 코드별 제목 · 할 일(계약 7.2)을 보이고,
 * 같은 계획으로 다시 할 수 있으면(retryable) '다시 만들기'를 둔다. 글을 고치려면 아래 입력창에 쓴다('글 고치기' 없음).
 * 목록 없이 제목 · 할 일 · 버튼뿐이라 가운데에 모은다.
 * 버튼은 꽉 찬 색 없이 테두리 버튼으로 둔다: 모델 칸 카드(대기 · 만드는 중 · 실패)는 테두리 버튼, 꽉 찬 파랑은
 * 앞으로 나아가는 행동(이대로 만들기 · 이 모양으로 진행 · 견적 받기)에만 쓴다 (2026-11-03 민석, A안).
 * 수치만 고치면 되는 실패(치수 · 장비 크기 · 구멍 위치)는 '수치 고치기'로 고른 값이 남은 확인 카드로 돌아간다
 */
export function GenFailure({
  failure,
  job,
  onRetry,
  retrying,
  retryError,
  onEditValues,
}: Readonly<{
  failure: ModelJobFailure;
  /** 실패한 작업. 키링 구멍을 내지 못한 실패를 따로 알린다 */
  job?: Pick<ModelJob, 'plan'>;
  onRetry: () => void;
  retrying: boolean;
  retryError: string | null;
  /** 확인 카드로 돌아가기. 수치만 고치면 되는 실패(canEditValues)일 때만 넘긴다. 해석이 없는 작업(되찾은 작업)이면 없다 */
  onEditValues?: () => void;
}>) {
  const copy = failureCopy(failure, job);
  const hasActions = failure.retryable || onEditValues || retryError;
  return (
    <JobCard title={copy.title} centered>
      {/* 서버 문구(TIMEOUT)는 두 문장일 수 있어 문장마다 줄을 나눈다 */}
      <p className="text-label text-muted-foreground">
        <Sentences text={copy.action} />
      </p>
      {hasActions && (
        <JobCardActions error={retryError} centered>
          {failure.retryable && (
            <Button
              onClick={onRetry}
              loading={retrying}
              loadingText="다시 만드는 중"
            >
              다시 만들기
            </Button>
          )}
          {onEditValues && (
            <Button onClick={onEditValues} disabled={retrying}>
              수치 고치기
            </Button>
          )}
        </JobCardActions>
      )}
    </JobCard>
  );
}
