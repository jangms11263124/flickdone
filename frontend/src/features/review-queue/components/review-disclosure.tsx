import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * 접고 펼치는 영역. 길어지기 쉬운 운영자용 정보(원가·유사 이력·AI 호출 기록)를 접어 두어
 * 처리 영역까지 내려가는 거리를 줄인다. 네이티브 details라 키보드·스크린리더가 그대로 동작하고,
 * 상세를 조용히 다시 조회해도 같은 요소가 남아 사용자가 펼친 상태가 유지된다.
 */
export function ReviewDisclosure({
  title,
  hint,
  defaultOpen = false,
  level = 'item',
  children,
}: Readonly<{
  title: string;
  /** 접힌 채로도 읽히는 요약 (예: 원가·마진율, 건수) */
  hint?: ReactNode;
  defaultOpen?: boolean;
  /** item: 품목 카드 안 소제목, section: 상세의 큰 영역 */
  level?: 'item' | 'section';
  children: ReactNode;
}>) {
  return (
    <section
      aria-label={title}
      className={cn(
        'border-t border-border',
        level === 'section' ? 'pt-5' : 'pt-3',
      )}
    >
      <details open={defaultOpen || undefined} className="group grid gap-2">
        <summary
          className={cn(
            'flex cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-0.5 rounded-field focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [&::-webkit-details-marker]:hidden',
            level === 'section'
              ? 'text-body font-bold'
              : 'text-label font-semibold',
          )}
        >
          <ChevronRight
            aria-hidden="true"
            className="size-4 shrink-0 transition-transform group-open:rotate-90"
          />
          <span>{title}</span>
          {hint && (
            <span className="text-label font-normal text-muted-foreground">
              {hint}
            </span>
          )}
        </summary>
        {children}
      </details>
    </section>
  );
}
