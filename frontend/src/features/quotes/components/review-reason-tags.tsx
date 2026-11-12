import { Badge } from '@/components/ui/badge';

export function ReviewReasonTags({
  dueDateReview = false,
  specReview = false,
  itemReview = false,
}: Readonly<{
  dueDateReview?: boolean;
  specReview?: boolean;
  itemReview?: boolean;
}>) {
  const reasons = [
    dueDateReview && '빠른 희망 수령일',
    specReview && '사양서 확인',
    itemReview && '제작 조건 확인',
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
