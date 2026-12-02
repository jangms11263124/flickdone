import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import type { Validity } from '../utils/quote-list';

/**
 * 견적 유효기간 '4일 남음' · '오늘까지' · 만료일 (08 견적 탭 · 02 최근 견적).
 * 곧 끝나면(3일 이하) 노랑, 끝났으면 흐린 글자 (docs/screens.md 5장 26 · 27번). 날짜는 마우스를 올리면 보이고 화면 읽기 프로그램은 함께 읽는다
 */
export function QuoteValidity({
  validity,
  label,
  className,
}: Readonly<{
  validity: Validity;
  /** validity.text 대신 보일 말 (02 최근 견적 '3일 후 만료') */
  label?: string;
  className?: string;
}>) {
  const { date, soon, ended } = validity;
  const text = label ?? validity.text;
  const until = ended ? null : <span className="sr-only"> ({date}까지)</span>;
  if (soon) {
    return (
      <Badge
        tone="warning"
        icon={null}
        title={`${date}까지`}
        className={className}
      >
        {text}
        {until}
      </Badge>
    );
  }
  return (
    <span
      title={ended ? undefined : `${date}까지`}
      className={cn(
        'whitespace-nowrap tabular-nums',
        ended && 'text-muted-foreground',
        className,
      )}
    >
      {text}
      {until}
    </span>
  );
}
