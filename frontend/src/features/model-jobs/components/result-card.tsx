import { useId, type ReactNode } from 'react';
import { Check, Info, Sparkles, TriangleAlert } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { ModelJobResult } from '../api/model-jobs-api';
import { formatElapsed } from '../utils/job-progress';
import {
  resultChecks,
  type CheckTone,
  type ResultCheck,
} from '../utils/result-checks';

/**
 * AI 대화에 남는 결과 카드 틀 (와이어프레임 GenResult "수정 1을 만들었어요 · 2분 31초", EditUploaded
 * "윗면 가운데에 구멍을 뚫었어요 · 8초"). 제목 · 걸린 시간만 정하고 안의 내용과 버튼은 children으로 받아
 * 올린 파일 고치기(S15P31D110-235)도 같은 틀을 쓴다. AI 대화 카드 틀은 02 공통 부품이 오면 그것으로 바꾼다
 */
export function ResultCard({
  title,
  seconds,
  children,
}: Readonly<{
  title: string;
  /** 걸린 초. 모르면 null(시간을 빼고 보인다) */
  seconds: number | null;
  children?: ReactNode;
}>) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className="grid gap-3 rounded-card border border-border bg-card p-4"
    >
      <div className="flex items-start gap-2.5">
        <span
          aria-hidden="true"
          className="grid size-7 shrink-0 place-items-center rounded-full bg-secondary text-accent-foreground"
        >
          <Sparkles className="size-3.5" />
        </span>
        <h3 id={titleId} className="min-w-0 flex-1 text-title font-semibold">
          {title}
        </h3>
        {seconds !== null && (
          <p className="shrink-0 pt-0.5 text-caption text-muted-foreground tabular-nums">
            <span className="sr-only">걸린 시간 </span>
            {formatElapsed(seconds)}
          </p>
        )}
      </div>
      {children}
    </section>
  );
}

const TONE_ICON: Record<CheckTone, ReactNode> = {
  ok: <Check className="mt-0.5 size-4 shrink-0 text-muted-foreground" />,
  warn: <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />,
  info: <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" />,
};

/** 화면 읽기 프로그램이 아이콘 대신 읽는 말 */
const TONE_TEXT: Record<CheckTone, string> = {
  ok: '',
  warn: '주의: ',
  info: '안내: ',
};

/** 고객이 바란 것 말고 달라진 점: 자동으로 고친 것 · 조심할 점 · 그 밖의 안내 (출력 가능 판정과 확인하지 못함은 아니다) */
const isChange = (check: ResultCheck) =>
  check.key !== 'unmeasured' &&
  !(check.key === 'verdict' && check.tone === 'ok');

const TONE_CLASS: Record<CheckTone, string> = {
  ok: 'text-foreground',
  warn: 'text-warning',
  info: 'text-muted-foreground',
};

/**
 * 출력 가능 판정 · 자동으로 고친 것 · 조심할 점 · 확인하지 못한 항목 (계약 7.1 dfmPreview · warnings).
 * 색 말고도 아이콘 모양(체크 · 세모 · i)으로 나누고, 화면 읽기에는 "주의" · "안내"를 붙인다.
 * changesOnly면 자동으로 고친 것 · 조심할 점만 보인다(올린 파일 고치기: 쓰면 다시 분석하므로 판정 · 확인하지 못함은 뺀다).
 * 보일 줄이 없으면 그리지 않는다
 */
export function ResultChecks({
  result,
  changesOnly = false,
  className,
}: Readonly<{
  result: ModelJobResult;
  changesOnly?: boolean;
  className?: string;
}>) {
  const checks = changesOnly
    ? resultChecks(result).filter(isChange)
    : resultChecks(result);
  if (checks.length === 0) return null;
  return (
    <ul className={cn('grid gap-2 text-label', className)}>
      {checks.map((check) => (
        <li
          key={check.key}
          className={cn('flex items-start gap-2', TONE_CLASS[check.tone])}
        >
          <span aria-hidden="true" className="contents">
            {TONE_ICON[check.tone]}
          </span>
          <span className="grid min-w-0 gap-0.5 text-pretty">
            <span>
              {TONE_TEXT[check.tone] && (
                <span className="sr-only">{TONE_TEXT[check.tone]}</span>
              )}
              {check.text}
            </span>
            {check.detail && (
              <span className="text-caption text-muted-foreground">
                {check.detail}
              </span>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}
