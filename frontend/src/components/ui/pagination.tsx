import type { ReactNode } from 'react';
import Link from 'next/link';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';

/** 전체 페이지 수. 목록이 비어도 1 */
export function pageCount(total: number, size: number) {
  return Math.max(1, Math.ceil(total / Math.max(1, size)));
}

/** 보여 줄 페이지 번호. 지금 페이지를 가운데에 두고 최대 max개, 양 끝에서는 안쪽으로 민다 */
export function pageWindow(current: number, count: number, max = 5): number[] {
  const half = Math.floor(max / 2);
  const end = Math.min(count, Math.max(current - half, 1) + max - 1);
  const start = Math.max(1, end - max + 1);
  return Array.from({ length: end - start + 1 }, (_, i) => start + i);
}

type PaginationProps = {
  page: number;
  size: number;
  total: number;
  /** 그 페이지의 주소. 페이지 이동은 링크라서 뒤로 가기 · 새로고침해도 같은 페이지가 보인다 */
  hrefFor: (page: number) => string;
  className?: string;
};

const ITEM_CLASS =
  'inline-flex size-11 items-center justify-center rounded-field border text-label tabular-nums transition-colors';

/** 목록 페이지 이동 (와이어프레임 08). 한 페이지뿐이면 그리지 않는다 */
function Pagination({
  page,
  size,
  total,
  hrefFor,
  className,
}: Readonly<PaginationProps>) {
  const count = pageCount(total, size);
  if (count <= 1) return null;

  return (
    <nav aria-label="페이지 이동" className={className}>
      <ul className="flex flex-wrap items-center justify-center gap-2">
        <li>
          <StepLink
            label="이전 페이지"
            href={page > 1 ? hrefFor(Math.min(page, count + 1) - 1) : null}
          >
            <ChevronLeft className="size-4" aria-hidden="true" />
          </StepLink>
        </li>
        {pageWindow(page, count).map((number) => (
          <li key={number}>
            <Link
              href={hrefFor(number)}
              aria-current={number === page ? 'page' : undefined}
              className={cn(
                ITEM_CLASS,
                number === page
                  ? 'border-transparent bg-primary font-bold text-primary-foreground'
                  : 'border-input text-foreground hover:bg-secondary',
              )}
            >
              {number}
            </Link>
          </li>
        ))}
        <li>
          <StepLink
            label="다음 페이지"
            href={page < count ? hrefFor(page + 1) : null}
          >
            <ChevronRight className="size-4" aria-hidden="true" />
          </StepLink>
        </li>
      </ul>
    </nav>
  );
}

/** 이전 · 다음 페이지. 갈 페이지가 없으면 누를 수 없는 표시만 남긴다 */
function StepLink({
  label,
  href,
  children,
}: Readonly<{
  label: string;
  href: string | null;
  children: ReactNode;
}>) {
  if (href === null) {
    return (
      <span // NOSONAR: 갈 곳 없는 이전 · 다음을 '누를 수 없는 링크'로 읽힌다. href 없는 <a>는 S6844가 되어 span에 role을 둔다
        role="link"
        aria-disabled="true"
        aria-label={label}
        className={cn(ITEM_CLASS, 'border-transparent text-disabled-text')}
      >
        {children}
      </span>
    );
  }
  return (
    <Link
      href={href}
      aria-label={label}
      className={cn(
        ITEM_CLASS,
        'border-input text-foreground hover:bg-secondary',
      )}
    >
      {children}
    </Link>
  );
}

export { Pagination };
