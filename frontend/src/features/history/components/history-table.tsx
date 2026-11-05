import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** 머리 칸 · 칸 공통 모양 */
export const HEAD_CELL =
  'px-4 py-3 text-label font-semibold whitespace-nowrap text-muted-foreground';
export const CELL = 'px-4 py-3 align-middle';
/** 몸통 한 줄. 버튼이 있는 줄과 없는 줄의 높이를 같게 한다(버튼 48px + 위아래 여백) */
export const ROW = 'h-18 border-t border-border';
/** 목록의 상태 · 유효기간 글자 크기. 글자만인 상태와 색 배지가 같은 크기로 보이게 한다 */
export const STATUS_TEXT = 'text-label';

/** 좁은 화면(md 미만)의 카드 한 장 */
export const CARD = 'grid gap-2 rounded-card border border-border bg-card p-4';

/**
 * 08 목록. 넓은 화면(md 이상)은 표, 좁은 화면은 같은 줄을 카드로 쌓는다(cards).
 * 표가 그래도 넘치면 이 상자 안에서 옆으로 민다. caption은 화면 읽기 프로그램에만 읽힌다
 */
export function HistoryTable({
  caption,
  cards,
  children,
}: {
  caption: string;
  /** 좁은 화면에서 보일 카드들(li) */
  cards: ReactNode;
  /** thead · tbody */
  children: ReactNode;
}) {
  return (
    <>
      <ul aria-label={caption} className="grid gap-3 md:hidden">
        {cards}
      </ul>
      {/* 내용이 있는 표 상자는 좁은 화면의 카드처럼 바탕을 칠한다 (docs/ui-rules.md 3.4) */}
      <div className="overflow-x-auto rounded-card border border-border bg-card max-md:hidden">
        <table className="w-full min-w-4xl table-fixed border-collapse text-left text-body">
          <caption className="sr-only">{caption}</caption>
          {children}
        </table>
      </div>
    </>
  );
}

/** 값이 없는 칸 '—'. 화면 읽기 프로그램에는 '없음'으로 읽힌다 */
export function NoValue({ className }: { className?: string }) {
  return (
    <>
      <span
        aria-hidden="true"
        className={cn('text-muted-foreground', className)}
      >
        —
      </span>
      <span className="sr-only">없음</span>
    </>
  );
}
