import { cn } from '@/lib/utils';

/**
 * 말로 만드는 동안 미리보기 가운데 ○ → △ → □ 로딩 (2차 QA 32번).
 * 세 모양을 겹쳐 두고 차례로 나타낸다(globals.css shape-loader). 움직임 줄이기면 원 하나만 멈춰 둔다.
 * 그림이라 읽지 않는다. 할 일 문구는 옆 글과 대화의 진행 카드가 알린다
 */
export function ShapeLoader({ className }: Readonly<{ className?: string }>) {
  return (
    <svg
      viewBox="0 0 64 64"
      aria-hidden="true"
      data-shape-loader=""
      className={cn('shape-loader size-16 text-primary', className)}
      fill="currentColor"
    >
      <circle cx="32" cy="32" r="22" />
      <path d="M32 9 56 53H8Z" />
      <rect x="11" y="11" width="42" height="42" rx="4" />
    </svg>
  );
}
