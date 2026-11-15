'use client';

import { ArrowRight, Redo2, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import { jobSpecLine } from '../utils/plan-draft';
import { ConfirmedSummary } from './confirmed-summary';
import {
  makingSeconds,
  versionDirection,
  versionName,
  versionTitle,
  type ModelVersion,
} from '../utils/model-versions';
import { ResultCard, ResultChecks } from './result-card';

/**
 * 말로 만들기 결과 카드 (와이어프레임 GenResult 오른쪽). AI 대화에서 모양마다 하나씩 쌓인다.
 * - 카드마다 무엇을 만들었는지 한 줄을 둔다: 그 모양을 만든 확인 카드의 AI 문장(값을 고쳤으면 고친 값, 4차 QA 18번).
 *   해석이 없으면(되찾은 작업) 처음 모양 카드에만 요약("아기 고양이 피규어 · 가장 긴 변 40mm · 키링 고리(구멍 4mm)")을 둔다
 * - 마지막 카드만 확인 줄과 버튼을 둔다. 앞 카드는 제목 · 걸린 시간만 남긴다
 * - 버튼은 모델 칸에서 고른 모양을 따른다: 마지막 모양이면 '이 모양으로 진행', 다른 모양을 골랐으면
 *   '처음 모양으로 진행'처럼 그 이름을 쓰고, 확인 줄도 그 모양의 것을 보인다. '처음 모양으로'는 처음 모양을 고른다
 * - 결과 등록 API(accept)가 없으면(onProceed 없음) '이 모양으로 진행 · 준비 중'으로 누를 수 없게 둔다
 * 꽉 찬 파랑은 앞으로 나아가는 '이 모양으로 진행'에만 쓴다 (2026-11-03 민석, 버튼 규칙 A안)
 */
export function GenResultCard({
  versions,
  index,
  selected,
  onSelect,
  onProceed,
  showProceed = true,
  proceeding = false,
  proceedError = null,
  locked = false,
  subjectKo,
}: Readonly<{
  versions: readonly ModelVersion[];
  /** 이 카드의 모양 순서 */
  index: number;
  /** 모델 칸에서 고른 모양 */
  selected: number;
  onSelect: (index: number) => void;
  /** 고른 모양으로 견적에 넣고 제작 조건으로 (useAcceptModelJob.proceed). 없으면 준비 중 */
  onProceed?: (jobId: string) => void;
  showProceed?: boolean;
  proceeding?: boolean;
  proceedError?: string | null;
  /** 다른 모양을 만드는 중이면 버튼을 잠근다 */
  locked?: boolean;
  /** 해석의 대상 이름 ("아기 고양이 피규어") */
  subjectKo?: string;
}>) {
  const version = versions[index];
  if (!version) return null;
  const latest = index === versions.length - 1;
  const picked = versions[selected] ? selected : index;
  const target = versions[picked];
  return (
    <ResultCard
      title={versionTitle(index)}
      seconds={makingSeconds(version.job)}
    >
      {version.interpretation ? (
        <ConfirmedSummary
          job={version.job}
          interpretation={version.interpretation}
        />
      ) : (
        index === 0 && (
          <p className="text-label text-muted-foreground">
            {jobSpecLine(version.job, subjectKo)}
          </p>
        )
      )}
      {latest && (
        <>
          <div className="grid gap-1.5">
            {picked !== index && (
              <p className="text-caption text-muted-foreground">
                {versionName(picked)}
              </p>
            )}
            <ResultChecks result={target.job.result} />
          </div>
          {proceedError && (
            <p role="alert" className="text-label text-danger">
              <Sentences text={proceedError} />
            </p>
          )}
          {/* 주 버튼은 줄 오른쪽 끝, 보조 버튼은 그 왼쪽 (docs/ui-rules.md 2.5). 좁은 화면은 같은 폭으로 쌓는다 */}
          <div className="grid gap-2 sm:flex sm:flex-wrap sm:justify-end">
            {versions.length > 1 && (
              <Button
                onClick={() => onSelect(picked === 0 ? index : 0)}
                disabled={proceeding}
              >
                {picked === 0 ? (
                  <Redo2 aria-hidden="true" />
                ) : (
                  <Undo2 aria-hidden="true" />
                )}
                {picked === 0 ? versionDirection(index) : '처음 모양으로'}
              </Button>
            )}
            {showProceed &&
              (onProceed ? (
                <Button
                  variant="primary"
                  onClick={() => onProceed(target.job.jobId)}
                  loading={proceeding}
                  loadingText="견적에 넣는 중"
                  disabled={locked}
                >
                  {picked === index
                    ? '이 모양으로 진행'
                    : `${versionDirection(picked)} 진행`}
                  <ArrowRight aria-hidden="true" />
                </Button>
              ) : (
                <Button variant="primary" disabled>
                  이 모양으로 진행 · 준비 중
                </Button>
              ))}
          </div>
        </>
      )}
    </ResultCard>
  );
}
