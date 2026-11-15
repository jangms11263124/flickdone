import { Sentences } from '@/components/ui/sentences';
import { cn } from '@/lib/utils';
import type { ModelInterpretation } from '../api/contract';
import type { ModelJob } from '../api/model-jobs-api';
import { draftFromJob, draftSpec, isDraftEdited } from '../utils/plan-draft';
import { EditedSummary } from './gen-confirm';

/**
 * 접수한 작업이 무엇을 만들기로 했는지 한 줄 (4차 QA 18번). 확인 카드('이렇게 만들게요')는 '이대로 만들기'를 누르면
 * 진행 카드로 바뀌어 사라지므로, 그 AI 문장을 진행 카드 · 결과 카드의 요약 줄 자리에 남긴다.
 * 값을 고쳐 접수했으면 AI 문장의 숫자가 맞지 않아 확인 카드처럼 고친 값으로 다시 쓴다
 */
export function ConfirmedSummary({
  job,
  interpretation,
  className,
}: Readonly<{
  job: Pick<ModelJob, 'plan' | 'output'>;
  interpretation: ModelInterpretation;
  className?: string;
}>) {
  const draft = draftFromJob(job, interpretation);
  const spec = draftSpec(draft, interpretation);
  const edited =
    isDraftEdited(draft, interpretation) && Object.values(spec).some(Boolean);
  return (
    <p
      className={cn('text-label text-pretty text-muted-foreground', className)}
    >
      {edited ? (
        <EditedSummary spec={spec} />
      ) : (
        <Sentences text={interpretation.summaryKo} />
      )}
    </p>
  );
}
