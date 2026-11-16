import { Badge } from '@/components/ui/badge';
import { ITEM_REVIEW_FALLBACK } from '../utils/review-reasons';

export function ReviewReasonTags({
  dueDateReview = false,
  specReview = false,
  itemReview = false,
  itemReasons = [],
}: Readonly<{
  dueDateReview?: boolean;
  specReview?: boolean;
  itemReview?: boolean;
  /** 검토 대상 품목의 제작 검사 실패 항목 ('파일에 고칠 곳이 있어요' 등, 4차 QA 3번). 비어 있으면 '제작 조건 확인' */
  itemReasons?: readonly string[];
}>) {
  const itemTags =
    itemReasons.length > 0 ? itemReasons : [ITEM_REVIEW_FALLBACK];
  const reasons = [
    dueDateReview && '희망일이 예상 납기보다 빨라요',
    specReview && '사양서 확인',
    ...(itemReview ? itemTags : []),
  ].filter(Boolean);
  if (reasons.length === 0) reasons.push('추가 확인');
  return (
    <ul aria-label="운영자 확인 사유" className="flex flex-wrap gap-1.5 py-1">
      {reasons.map((reason) => (
        <li key={String(reason)}>
          <Badge
            tone="warning"
            icon={null}
            className="border border-warning/40 bg-card"
          >
            {reason}
          </Badge>
        </li>
      ))}
    </ul>
  );
}
