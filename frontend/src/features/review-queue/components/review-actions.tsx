import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { ReviewTaskDetail } from '../types';
import { reviewActionAvailability } from '../utils/review-labels';

type ReviewActionsProps = {
  task: Pick<ReviewTaskDetail, 'status' | 'items'>;
  /** 처리 기능이 붙는 후속 작업(승인·반려, 품목 조정)이 넘긴다. 없으면 해당 버튼은 누를 수 없다 */
  onApprove?: () => void;
  onAdjust?: () => void;
  onReject?: () => void;
  className?: string;
};

const nos = (itemNos: number[]) => itemNos.join(', ');

/**
 * 승인·조정·반려로 들어가는 영역. 데이터로 처리 가능 여부와 막힌 이유를 정하고 (docs/api.md 6장 공통 규칙),
 * 실제 처리 동작은 핸들러를 받는 쪽에서 붙인다. 막힌 처리는 핸들러가 있어도 누를 수 없다.
 * 상세가 길어도 버튼이 늘 보이도록 상세 아래쪽에 고정해 쓴다(className으로 sticky를 준다).
 */
export function ReviewActions({
  task,
  onApprove,
  onAdjust,
  onReject,
  className,
}: ReviewActionsProps) {
  const availability = reviewActionAvailability(task);
  const reasons: string[] = [];
  if (!availability.open) {
    reasons.push('이미 처리된 검토 건이라 다시 처리할 수 없어요.');
  } else {
    if (availability.unusableFileItemNos.length > 0)
      reasons.push(
        `품목 ${nos(availability.unusableFileItemNos)}의 파일을 쓸 수 없어 승인·조정할 수 없어요. 반려만 할 수 있어요.`,
      );
    if (availability.noPriceItemNos.length > 0)
      reasons.push(
        `품목 ${nos(availability.noPriceItemNos)}에 가격이 없어 승인할 수 없어요. 조정에서 단가를 정해주세요.`,
      );
  }
  const ready = Boolean(onApprove ?? onAdjust ?? onReject);
  return (
    <section
      aria-label="검토 처리"
      className={cn(
        'grid gap-2 border-t border-border bg-card px-4 py-3 md:px-6',
        className,
      )}
    >
      <h3 className="sr-only">처리</h3>
      {reasons.length > 0 && (
        <ul className="grid gap-0.5 text-caption text-muted-foreground">
          {reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="primary"
          disabled={!availability.canApprove || !onApprove}
          onClick={onApprove}
        >
          승인
        </Button>
        <Button
          disabled={!availability.canAdjust || !onAdjust}
          onClick={onAdjust}
        >
          품목 조정
        </Button>
        <Button
          variant="danger"
          disabled={!availability.canReject || !onReject}
          onClick={onReject}
        >
          반려
        </Button>
        {availability.open && !ready && (
          <p className="text-caption text-muted-foreground">
            승인·조정·반려 처리는 아직 연결되지 않았어요.
          </p>
        )}
      </div>
    </section>
  );
}
