import { Check, LoaderCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { JobStep, StepState } from '../utils/job-progress';

const STATE_TEXT: Record<StepState, string> = {
  done: '완료',
  current: '하는 중',
  pending: '',
};

const MARK_CLASS: Record<StepState, string> = {
  done: 'border-accent-foreground text-accent-foreground',
  current: 'border-primary bg-primary text-primary-foreground',
  pending: 'border-border',
};

// 끝낸 단계는 체크만 두고 글자를 흐리게 해 지금 단계만 눈에 띄게 한다
const LABEL_CLASS: Record<StepState, string> = {
  done: 'text-muted-foreground',
  current: 'font-semibold text-foreground',
  pending: 'text-muted-foreground',
};

/**
 * 만드는 단계 6개 (와이어프레임 GenQueue · GenProgress). 끝낸 단계는 체크, 하는 중인 단계는 파랗게 채운 원 안에서
 * 도는 표시 · 굵은 글씨로 색 말고도 구분하고(움직임 줄이기 설정이면 globals.css가 멈춘다), 화면 읽기 프로그램에는 상태를 글로 붙인다
 */
export function GenSteps({
  steps,
  className,
}: Readonly<{ steps: readonly JobStep[]; className?: string }>) {
  return (
    <ol className={cn('grid gap-2.5', className)}>
      {steps.map((step) => (
        <li
          key={step.key}
          aria-current={step.state === 'current' ? 'step' : undefined}
          data-state={step.state}
          className={cn(
            'flex items-center gap-3 text-label',
            LABEL_CLASS[step.state],
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              'grid size-6 shrink-0 place-items-center rounded-full border',
              MARK_CLASS[step.state],
            )}
          >
            {step.state === 'done' && <Check className="size-3.5" />}
            {step.state === 'current' && (
              <LoaderCircle className="size-3.5 animate-spin" />
            )}
          </span>
          {step.label}
          {STATE_TEXT[step.state] && (
            <span className="sr-only"> {STATE_TEXT[step.state]}</span>
          )}
        </li>
      ))}
    </ol>
  );
}
