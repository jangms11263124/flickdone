import { Clock } from 'lucide-react';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import type { ReviewTaskStatus } from '../types';

const TONES: Record<ReviewTaskStatus, BadgeTone> = {
  OPEN: 'warning',
  APPROVED: 'success',
  ADJUSTED: 'success',
  REJECTED: 'danger',
};

/** 검토 건 상태는 견적 상태(IN_REVIEW 등)와 별도로 표시한다. */
export function ReviewTaskStatusBadge({
  status,
}: Readonly<{
  status: ReviewTaskStatus;
}>) {
  return (
    <Badge
      tone={TONES[status] ?? 'neutral'}
      icon={status === 'OPEN' ? Clock : undefined}
    >
      {status}
    </Badge>
  );
}
