import { Badge } from '@/components/ui/badge';
import { MiddleTruncate } from '@/components/ui/middle-truncate';
import type { ReviewTagGroup } from '../utils/review-reasons';

/** 운영자 확인 사유 태그 줄 (문구는 utils/review-reasons.ts reviewTags) */
export function ReviewReasonTags({
  tags,
  label = '운영자 확인 사유',
  className = 'py-1',
}: Readonly<{
  tags: readonly string[];
  label?: string;
  className?: string;
}>) {
  if (tags.length === 0) return null;
  return (
    <ul aria-label={label} className={`flex flex-wrap gap-1.5 ${className}`}>
      {tags.map((tag) => (
        <li key={tag}>
          <Badge
            tone="warning"
            icon={null}
            className="border border-warning/40 bg-card"
          >
            {tag}
          </Badge>
        </li>
      ))}
    </ul>
  );
}

/**
 * 품목이 둘 이상인 견적의 확인 창: 품목 이름 아래 그 품목의 태그, 견적 전체 사유는 '견적 전체' 아래 (2026-11-19 시안).
 * 품목이 하나면 이름 없이 태그만 둔다
 */
export function ReviewReasonGroups({
  groups,
  nameOf,
  showNames,
}: Readonly<{
  groups: readonly ReviewTagGroup[];
  nameOf: (itemNo: number) => string | undefined;
  showNames: boolean;
}>) {
  if (!showNames)
    return (
      <ReviewReasonTags
        tags={[...new Set(groups.flatMap((group) => group.tags))]}
        className="pt-1"
      />
    );
  return (
    <div className="grid gap-2.5 pt-1">
      {groups.map((group) => {
        const name =
          group.itemNo === null
            ? '견적 전체'
            : (nameOf(group.itemNo) ?? `품목 ${group.itemNo}`);
        return (
          <div key={group.itemNo ?? 'quote'} className="grid gap-1">
            <MiddleTruncate
              text={name}
              className="text-caption font-semibold text-muted-foreground"
            />
            <ReviewReasonTags
              tags={group.tags}
              label={`${name} 운영자 확인 사유`}
              className=""
            />
          </div>
        );
      })}
    </div>
  );
}
