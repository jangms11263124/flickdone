import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { ReviewTaskDetail } from '../types';
import { reviewActionAvailability } from '../utils/review-labels';

type ReviewActionsProps = {
  task: Pick<ReviewTaskDetail, 'status' | 'items' | 'reasons'>;
  /** 각 처리를 시작하는 핸들러(대화상자 열기 등). 아직 붙지 않은 처리는 넘기지 않으며, 그 버튼은 누를 수 없다 */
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
}: Readonly<ReviewActionsProps>) {
  const availability = reviewActionAvailability(task);
  const reasons: string[] = [];
  if (!availability.open) {
    reasons.push('이미 처리된 검토 건이라 다시 처리할 수 없어요.');
  } else if (availability.prohibitedKeyword) {
    // 서버도 이 사유를 먼저 판정한다. 승인·조정이 막힌 이유는 이것 하나라 다른 사유는 따로 보이지 않는다
    reasons.push('금지 키워드가 있는 견적이라 반려만 할 수 있어요.');
  } else {
    if (availability.unusableFileItemNos.length > 0)
      reasons.push(
        `품목 ${nos(availability.unusableFileItemNos)}의 파일을 쓸 수 없어 승인·조정할 수 없어요. 반려만 할 수 있어요.`,
      );
    if (availability.noPriceItemNos.length > 0)
      reasons.push(
        `품목 ${nos(availability.noPriceItemNos)}에 가격이 없어 승인할 수 없어요. 품목 조정에서 가격을 확정해주세요.`,
      );
  }
  const unconnected = [
    onApprove ? null : '승인',
    onAdjust ? null : '조정',
    onReject ? null : '반려',
  ].filter((name) => name !== null);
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
        {availability.open && unconnected.length > 0 && (
          <p className="text-caption text-muted-foreground">
            {unconnected.join('·')} 처리는 아직 연결되지 않았어요.
          </p>
        )}
      </div>
    </section>
  );
}
