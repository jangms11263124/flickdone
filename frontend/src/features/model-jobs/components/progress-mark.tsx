import { LoaderCircle } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * 진행 중 표시: 파랗게 채운 원 안에서 도는 표시. 만드는 단계 목록의 '하는 중' 단계와 모델 칩의 '만드는 중'이 같은 모양을 쓴다.
 * 움직임 줄이기 설정이면 globals.css가 멈춘다. 그림이라 읽지 않으니 옆에 글(sr-only)로 상태를 붙인다
 */
export function ProgressMark({
  size = 'md',
  className,
}: Readonly<{ size?: 'sm' | 'md'; className?: string }>) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'grid shrink-0 place-items-center rounded-full border border-primary bg-primary text-primary-foreground',
        size === 'sm' ? 'size-5' : 'size-6',
        className,
      )}
    >
      <LoaderCircle
        className={cn('animate-spin', size === 'sm' ? 'size-3' : 'size-3.5')}
      />
    </span>
  );
}
