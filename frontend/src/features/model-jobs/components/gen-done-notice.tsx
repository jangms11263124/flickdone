'use client';

import { useId } from 'react';
import { Check, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { formatElapsed } from '../utils/job-progress';
import {
  makingSeconds,
  versionObject,
  withObject,
  type ModelVersion,
} from '../utils/model-versions';
import { verdictLine } from '../utils/result-checks';

/**
 * 다 만들었다는 알림 카드 (와이어프레임 02 제작 조건 "아기 고양이 키링을 다 만들었어요 · 2분 08초 · 출력할 수 있는 모양이에요
 * [보기] ×"). 다른 모델 · 제작 조건을 보는 동안 다 만들면(useDoneNotice.notice) 02 화면이 모델 칸 아래쪽에 띄운다
 * (S15P31D110-236). 자리 잡기(위치 · 겹침)는 02 화면이 한다.
 * 수정이면 "아기 고양이 키링 수정 1을 다 만들었어요". '보기'는 테두리 버튼이다(꽉 찬 파랑은 앞으로 나아가는 행동에만, 버튼 규칙 A안).
 * 화면 읽기 프로그램은 처음부터 있던 알림 칸이 바뀔 때만 읽으므로, 알릴 것이 없어도(index null) 늘 그려 둔다
 */
export function GenDoneNotice({
  name,
  versions,
  index,
  onView,
  onDismiss,
}: Readonly<{
  /** 모델 칩 이름 ("아기 고양이 키링") */
  name: string;
  versions: readonly ModelVersion[];
  /** 알릴 모양의 순서 (useDoneNotice.notice). 없으면 빈 알림 칸만 둔다 */
  index: number | null;
  /** 그 모델 · AI 대화로 간다 */
  onView: () => void;
  onDismiss: () => void;
}>) {
  const titleId = useId();
  const version = index === null ? undefined : versions[index];
  let card = null;
  let message = '';
  if (version && index !== null) {
    const title =
      index === 0
        ? `${withObject(name)} 다 만들었어요`
        : `${name} ${versionObject(index)} 다 만들었어요`;
    const seconds = makingSeconds(version.job);
    const parts = [
      seconds === null ? null : formatElapsed(seconds),
      verdictLine(version.job.result),
    ].filter((part) => part !== null);
    message = `${title}. ${parts.join(' · ')}`;
    card = (
      <section
        aria-labelledby={titleId}
        className="flex w-full max-w-sm items-start gap-3 rounded-card border border-border bg-card p-3 pl-4 shadow-lg"
      >
        <Check
          aria-hidden="true"
          className="mt-0.5 size-5 shrink-0 text-primary"
        />
        <div className="grid min-w-0 flex-1 gap-0.5">
          <h3 id={titleId} className="text-label font-semibold text-balance">
            {title}
          </h3>
          {/* 좁은 화면에서 "출력할 / 수 있는"처럼 갈라지지 않게 조각마다 묶고 · 에서 줄을 바꾼다 */}
          <p className="text-caption text-muted-foreground tabular-nums">
            {parts.map((part, i) => (
              <span key={part}>
                {i > 0 && ' · '}
                <span className="whitespace-nowrap">{part}</span>
              </span>
            ))}
          </p>
        </div>
        {/* '보기'만으로는 무엇을 보는지 몰라 알림 제목을 설명으로 잇는다 (docs/ui-rules.md 10.4) */}
        <Button
          onClick={onView}
          aria-describedby={titleId}
          className="shrink-0"
        >
          보기
        </Button>
        <Button
          variant="quiet"
          size="icon"
          aria-label="알림 닫기"
          onClick={onDismiss}
          className="-mr-1 shrink-0"
        >
          <X aria-hidden="true" />
        </Button>
      </section>
    );
  }
  return (
    <>
      <p role="status" className="sr-only">
        {message}
      </p>
      {card}
    </>
  );
}
