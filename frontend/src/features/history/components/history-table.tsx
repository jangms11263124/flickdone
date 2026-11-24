import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** 머리 칸 · 칸 공통 모양 */
export const HEAD_CELL =
  'px-4 py-3 text-label font-semibold whitespace-nowrap text-muted-foreground';
export const CELL = 'px-4 py-3 align-middle';
/** 몸통 한 줄. 버튼이 있는 줄과 없는 줄의 높이를 같게 한다(버튼 48px + 위아래 여백) */
export const ROW = 'h-18 border-t border-border';
/**
 * 눌러서 여는 줄. 번호 링크(STRETCHED)가 줄 전체를 덮어 어디를 눌러도 열린다(휴대폰 카드와 같다).
 * 줄 안 버튼은 relative로 링크 위에 둔다
 */
export const LINK_ROW = 'relative transition-colors hover:bg-secondary';
/**
 * 번호 링크가 감싼 줄 · 카드 전체를 덮는다. 키보드로 오면 번호 글자가 아니라 덮은 줄 · 카드 전체에 포커스 선을 그린다
 * (선은 안쪽으로 그려 표 상자 끝에서 잘리지 않게, S15P31D110-351)
 */
export const STRETCHED =
  'after:absolute after:inset-0 after:rounded-card focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring';

/**
 * 두 탭 표의 칸 너비. 같은 자리(번호 · 상태 · 날짜 · 금액 · 할 일)는 같은 너비라 탭을 바꿔도 칸이 움직이지 않는다.
 * 남은 폭은 품목 칸이 쓴다 (S15P31D110-351)
 */
export const COL = {
  number: 'w-46',
  status: 'w-36',
  date: 'w-32',
  date2: 'w-36',
  amount: 'w-36',
  // 할 일: 새 견적 받기 · 다시 견적 받기(테두리 버튼)가 들어가는 폭. 작성 중 견적은 휴지통만
  action: 'w-48',
} as const;
/** 목록의 상태 · 유효기간 글자 크기. 글자만인 상태와 색 배지가 같은 크기로 보이게 한다 */
export const STATUS_TEXT = 'text-label';

/** 좁은 화면(md 미만)의 카드 한 장. 열을 하나로 정해 긴 파일 이름이 카드를 넓히지 않고 줄어들게 한다 (docs/ui-rules.md 4.2) */
export const CARD =
  'grid grid-cols-1 gap-2 rounded-card border border-border bg-card p-4';

/**
 * 08 목록. 넓은 화면(md 이상)은 표, 좁은 화면은 같은 줄을 카드로 쌓는다(cards).
 * 표가 그래도 넘치면 이 상자 안에서 옆으로 민다. caption은 화면 읽기 프로그램에만 읽힌다
 */
export function HistoryTable({
  caption,
  cards,
  minWidthClassName = 'min-w-4xl',
  children,
}: Readonly<{
  caption: string;
  /** 표가 이보다 좁아지면 상자 안에서 옆으로 민다. 칸이 많은 표는 넓힌다 */
  minWidthClassName?: string;
  /** 좁은 화면에서 보일 카드들(li) */
  cards: ReactNode;
  /** thead · tbody */
  children: ReactNode;
}>) {
  return (
    <>
      <ul aria-label={caption} className="grid gap-3 md:hidden">
        {cards}
      </ul>
      {/* 내용이 있는 표 상자는 좁은 화면의 카드처럼 바탕을 칠한다 (docs/ui-rules.md 3.4) */}
      <div className="overflow-x-auto rounded-card border border-border bg-card max-md:hidden">
        <table
          className={cn(
            'w-full table-fixed border-collapse text-left text-body',
            minWidthClassName,
          )}
        >
          <caption className="sr-only">{caption}</caption>
          {children}
        </table>
      </div>
    </>
  );
}

/** 값이 없는 칸 '—'. 화면 읽기 프로그램에는 '없음'으로 읽힌다 */
export function NoValue({ className }: Readonly<{ className?: string }>) {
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
