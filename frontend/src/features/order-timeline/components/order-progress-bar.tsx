import { cn } from '@/lib/utils';
import type { ProgressStep } from '../utils/order-progress';

/**
 * 07 진행 상황 바 (QA 후속 2026-11-13): 다섯 단계를 가로 한 줄 동그라미로 두고 지금 단계에 표시한다.
 * 지난 단계는 채운 원, 지금 단계는 테두리 + 가운데 점과 '현재', 남은 단계는 빈 원이다.
 * 원 사이 선은 지나온 만큼 파랗다. 휴대폰에서도 다섯 칸이 한 줄에 들도록 이름은 두 줄까지 접힌다
 */
export function OrderProgressBar({ steps }: { steps: ProgressStep[] }) {
  const current = steps.findIndex((step) => step.state === 'current');
  // 선은 첫 원 가운데부터 마지막 원 가운데까지(칸 폭의 10% ~ 90%)
  const filled = current <= 0 ? 0 : (current / (steps.length - 1)) * 80;
  return (
    <ol
      aria-label="주문 상태 타임라인"
      className="relative grid grid-cols-5 gap-1"
    >
      <span
        aria-hidden="true"
        className="absolute top-2.5 right-[10%] left-[10%] h-0.5 rounded-full bg-border md:top-3"
      />
      <span
        aria-hidden="true"
        className="absolute top-2.5 left-[10%] h-0.5 rounded-full bg-primary md:top-3"
        style={{ width: `${filled}%` }}
      />
      {steps.map((step) => (
        <li
          key={step.label}
          aria-current={step.state === 'current' ? 'step' : undefined}
          // content-start: 날짜 · '현재'가 있는 칸만 높아져도 원 · 이름 줄이 칸마다 같은 높이에 선다
          className="relative grid content-start justify-items-center gap-1.5 text-center"
        >
          <span
            aria-hidden="true"
            className={cn(
              'grid size-5.5 place-items-center rounded-full border-[3px] md:size-6.5',
              step.state === 'done' && 'border-primary bg-primary',
              step.state === 'current' &&
                'border-primary bg-card ring-4 ring-primary/20',
              step.state === 'upcoming' && 'border-border bg-card',
            )}
          >
            {step.state === 'current' && (
              <span className="size-2 rounded-full bg-primary md:size-2.5" />
            )}
          </span>
          <span
            className={cn(
              // 좁으면 '주문서 / 확인 중'처럼 고르게 두 줄로(한 글자만 남지 않게)
              'text-caption text-balance break-keep md:text-label',
              step.state === 'current' && 'font-semibold text-foreground',
              step.state === 'done' && 'text-foreground',
              step.state === 'upcoming' && 'text-muted-foreground',
            )}
          >
            {step.label}
            <span className="sr-only">
              {step.state === 'done'
                ? ' 지난 단계'
                : step.state === 'current'
                  ? ' 지금 단계'
                  : ' 남은 단계'}
            </span>
          </span>
          {step.state === 'current' && (
            <span
              aria-hidden="true"
              className="text-caption font-semibold text-primary"
            >
              현재
            </span>
          )}
          {step.date && (
            <span className="text-caption text-muted-foreground tabular-nums">
              {step.date}
            </span>
          )}
        </li>
      ))}
    </ol>
  );
}
