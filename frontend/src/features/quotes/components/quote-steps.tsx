import { Check } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  QUOTE_STEPS,
  quoteStepStates,
  quoteStepSummary,
  type QuoteStepKey,
  type QuoteStepState,
} from '../utils/quote-steps';

// 화면 읽기 프로그램용. 색만으로 구분하지 않는다 (와이어프레임 14 접근성 규칙)
const STATE_TEXT: Record<QuoteStepState, string> = {
  done: '완료',
  current: '현재 단계',
  upcoming: '남은 단계',
};

const ITEM_CLASS: Record<QuoteStepState, string> = {
  done: 'border-accent-foreground',
  current: 'border-primary',
  upcoming: 'border-border',
};

const MARK_CLASS: Record<QuoteStepState, string> = {
  done: 'border-accent-foreground text-accent-foreground',
  current: 'border-primary bg-primary text-primary-foreground',
  upcoming: 'border-border text-muted-foreground',
};

const LABEL_CLASS: Record<QuoteStepState, string> = {
  done: 'text-foreground',
  current: 'font-semibold text-foreground',
  upcoming: 'text-muted-foreground',
};

/**
 * 견적 단계 표시 (docs/screens.md 2장, 와이어프레임 v1.0 02 · 05). 데스크톱은 01 ~ 04 목록,
 * 휴대폰은 "제작 조건 2 / 4 · 다음: 견적 확인"과 막대(목록은 화면 읽기 프로그램이 그대로 읽는다).
 * 지난 단계는 체크, 현재 단계는 채운 원 · 굵은 글씨로 색 말고도 구분한다
 */
export function QuoteSteps({
  current,
  className,
}: Readonly<{ current: QuoteStepKey; className?: string }>) {
  const states = quoteStepStates(current);
  const summary = quoteStepSummary(current);
  return (
    <div className={cn('py-3', className)}>
      <ol
        aria-label="견적 단계"
        // 오른쪽 끝에 붙인다(2026-11-13 치형). 왼쪽은 제목이 시작하는 자리라 단계가 제목과 겨루지 않게
        className="sr-only md:not-sr-only md:flex md:flex-wrap md:justify-end md:gap-x-4.5 md:gap-y-2"
      >
        {QUOTE_STEPS.map((step, index) => {
          const state = states[index];
          return (
            <li
              key={step.key}
              aria-current={state === 'current' ? 'step' : undefined}
              data-state={state}
              className={cn(
                // 글자 위(감싼 py-3)와 아래(pb-3) 여백을 같게
                'flex items-center gap-2 border-b-2 pr-1 pb-3',
                ITEM_CLASS[state],
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  'grid size-6 shrink-0 place-items-center rounded-full border text-caption font-semibold tabular-nums',
                  MARK_CLASS[state],
                )}
              >
                {state === 'done' ? (
                  <Check className="size-3.5" />
                ) : (
                  String(index + 1).padStart(2, '0')
                )}
              </span>
              <span
                className={cn(
                  'text-label whitespace-nowrap',
                  LABEL_CLASS[state],
                )}
              >
                {step.label}
              </span>
              <span className="sr-only">{STATE_TEXT[state]}</span>
            </li>
          );
        })}
      </ol>

      <div aria-hidden="true" className="grid gap-2 md:hidden">
        <p className="text-label text-muted-foreground">
          <span className="font-semibold text-foreground">{summary.label}</span>{' '}
          <span className="tabular-nums">{summary.position}</span>
          {summary.next && ` · 다음: ${summary.next}`}
        </p>
        <div className="grid grid-cols-4 gap-1">
          {QUOTE_STEPS.map((step, index) => (
            <span
              key={step.key}
              className={cn(
                'h-1 rounded-full',
                states[index] === 'upcoming' ? 'bg-border' : 'bg-primary',
              )}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
