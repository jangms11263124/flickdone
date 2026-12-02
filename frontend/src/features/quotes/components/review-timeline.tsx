import { formatKstShortDateTime } from '@/lib/format-date';
import { cn } from '@/lib/utils';
import type { QuoteSheet } from '../api/quote-sheet-api';
import { reviewTimeline, type ReviewStep } from '../utils/review-timeline';

function dotClass(step: ReviewStep) {
  if (step.state === 'upcoming') return 'border-2 border-input bg-card';
  if (step.state === 'current') {
    return step.key === 'reply'
      ? 'bg-danger ring-4 ring-danger/30'
      : 'bg-primary ring-4 ring-primary/30';
  }
  return 'bg-muted-foreground';
}

/**
 * 다음 단계로 잇는 선. 넓은 화면은 칸 가운데 점에서 다음 칸 가운데 점까지 가로로(점 둘레는 비운다),
 * 휴대폰은 점 아래로 세로로. 아직 오지 않은 단계로는 점선
 */
function connectorClass(next: ReviewStep) {
  const upcoming = next.state === 'upcoming';
  return cn(
    'absolute top-6 bottom-0 left-3 -translate-x-1/2',
    'md:top-3 md:bottom-auto md:left-[calc(50%+0.75rem)] md:w-[calc(100%-1.5rem)] md:translate-x-0 md:-translate-y-1/2',
    upcoming
      ? 'w-0 border-l border-dashed border-input md:h-0 md:border-t md:border-l-0'
      : 'w-px bg-border md:h-px',
  );
}

/**
 * 06 · 06-2 진행 타임라인 (docs/screens.md 5장 10 · 96번): 숫자 없이 점과 선, 단계마다 처리 시각.
 * 넓은 화면은 다섯 단계를 가로 한 줄로(와이어프레임 06) 칸마다 가운데에 두어 상자 가운데에 오게 하고(2차 QA 추가 3),
 * 휴대폰은 07 주문 타임라인처럼 세로로 둔다.
 * 값이 없는 단계(AI 해석을 쓰지 않음 등)는 시각 없이 이름만, 아직 오지 않은 회신은 '예정'
 */
export function ReviewTimeline({
  quote,
}: Readonly<{
  quote: Pick<QuoteSheet, 'status' | 'timeline' | 'rejection'>;
}>) {
  const steps = reviewTimeline(quote);
  return (
    <section
      aria-labelledby="review-timeline-title"
      className="grid gap-4 rounded-card border border-border bg-card p-4"
    >
      <h2 id="review-timeline-title" className="text-title font-semibold">
        진행 상황
      </h2>
      <ol
        aria-labelledby="review-timeline-title"
        className="grid md:grid-cols-5"
      >
        {steps.map((step, index) => {
          const next = steps[index + 1];
          const current = step.state === 'current';
          return (
            <li
              key={step.key}
              aria-current={current ? 'step' : undefined}
              data-step={step.state}
              className={cn(
                'relative grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-3',
                'md:grid-cols-1 md:grid-rows-[1.5rem_auto] md:gap-y-2 md:px-1.5 md:text-center',
                next && 'pb-6 md:pb-0',
              )}
            >
              <span
                aria-hidden="true"
                className="flex justify-center pt-1.5 md:items-center md:pt-0"
              >
                <span className={cn('size-3 rounded-full', dotClass(step))} />
              </span>
              {next && (
                <span aria-hidden="true" className={connectorClass(next)} />
              )}
              <div
                className={cn(
                  'grid min-w-0 content-start gap-1 md:justify-items-center',
                  step.state === 'upcoming' && 'text-muted-foreground',
                )}
              >
                <span
                  className={cn(
                    'text-body',
                    current && 'font-bold',
                    current && step.key === 'reply' && 'text-danger',
                  )}
                >
                  {step.label}
                </span>
                {step.at && (
                  <time
                    dateTime={step.at}
                    className="text-caption text-muted-foreground tabular-nums"
                  >
                    {formatKstShortDateTime(step.at)}
                  </time>
                )}
                {current && step.key === 'review' && (
                  <span className="text-caption text-primary">진행 중</span>
                )}
                {step.state === 'upcoming' && (
                  <span className="text-caption">예정</span>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
