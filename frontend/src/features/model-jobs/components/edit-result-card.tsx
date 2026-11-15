'use client';

import type { MouseEvent } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import { refocusWithin } from '@/lib/focus';
import type { ModelJobOperation } from '../api/model-jobs-api';
import {
  makingSeconds,
  uploadedVersionName,
  versionDirection,
  versionObject,
  versionTitle,
  type ModelVersion,
} from '../utils/model-versions';
import { PRECISION_MM, mm, opBadges, opsTitle } from '../utils/precise-ops';
import { ResultCard, ResultChecks } from './result-card';

/**
 * 올린 파일 말로 고치기 결과 카드 (와이어프레임 EditUploaded "윗면 가운데에 구멍을 뚫었어요 · 8초"). AI 대화에서 수정마다 쌓인다.
 * - 정밀 편집: 제목은 한 일("윗면 가운데에 구멍을 뚫었어요"), 그 아래 면 · 위치 · 지름 · 깊이 배지와 오차 ±0.1mm
 * - 형태 편집(시험): 제목은 "수정 1을 만들었어요"
 * - 마지막 카드만 바뀐 점 · 안내 · 버튼을 둔다. 앞 카드는 제목 · 걸린 시간 · 배지만 기록으로 남는다
 * - 버튼은 모델 칸에서 고른 모양을 따른다: 수정을 보고 있으면 '원본 그대로' · '견적에 수정 N 쓰기',
 *   원본을 보고 있으면 '수정 N로'. 품목 파일 바꾸기 API가 없으면(onUse 없음) '견적에 수정 N 쓰기 · 준비 중'
 * 꽉 찬 파랑은 앞으로 나아가는 '견적에 수정 N 쓰기'에만 쓰고, 주 버튼은 줄 오른쪽 끝에 둔다 (docs/ui-rules.md 2.1 · 2.5)
 */
export function EditResultCard({
  versions,
  index,
  selected,
  onSelect,
  onUse,
  using = false,
  useError = null,
  applied = false,
  locked = false,
}: Readonly<{
  /** 다 만든 수정들 (useEditUploaded.versions). versions[0]이 수정 1이다 */
  versions: readonly ModelVersion[];
  /** 이 카드의 수정 순서 (versions 순서) */
  index: number;
  /** 모델 칸에서 고른 모양. 0은 원본, n은 수정 n (useEditUploaded.selected) */
  selected: number;
  onSelect: (selected: number) => void;
  /** 고친 결과를 견적 품목에 쓴다 (useApplyEdit.apply). 없으면 준비 중 */
  onUse?: (jobId: string) => void;
  using?: boolean;
  useError?: string | null;
  /** 이 수정을 견적에 썼는지 (useApplyEdit.applied가 이 작업이면) */
  applied?: boolean;
  /** 다른 수정을 만드는 중이면 버튼을 잠근다 */
  locked?: boolean;
}>) {
  const version = versions[index];
  if (!version) return null;
  const number = index + 1;
  const name = uploadedVersionName(number);
  const latest = index === versions.length - 1;
  const ops = version.job.plan.operations ?? [];
  const precise = version.job.kind === 'PRECISE_EDIT';
  const onOriginal = selected === 0;

  return (
    <ResultCard
      title={precise ? opsTitle(ops) : versionTitle(number)}
      seconds={makingSeconds(version.job)}
    >
      {precise && ops.length > 0 && <OpBadges ops={ops} />}
      {latest && (
        <>
          <ResultChecks result={version.job.result} changesOnly />
          <p className="text-label text-muted-foreground">
            <Sentences text={latestNote({ number, applied, onOriginal })} />
          </p>
          {useError && !onOriginal && (
            <p role="alert" className="text-label text-danger">
              <Sentences text={useError} />
            </p>
          )}
          {!applied && (
            <div className="grid gap-2 sm:flex sm:flex-wrap sm:justify-end">
              {onOriginal ? (
                <Button
                  onClick={(event) => selectHere(event, () => onSelect(number))}
                  disabled={locked}
                >
                  {versionDirection(number)}
                </Button>
              ) : (
                <>
                  <Button
                    onClick={(event) => selectHere(event, () => onSelect(0))}
                    disabled={using || locked}
                  >
                    원본 그대로
                  </Button>
                  {onUse ? (
                    <Button
                      variant="primary"
                      onClick={() => onUse(version.job.jobId)}
                      loading={using}
                      loadingText="견적에 쓰는 중"
                      disabled={locked}
                    >
                      견적에 {name} 쓰기
                    </Button>
                  ) : (
                    <Button variant="primary" disabled>
                      견적에 {name} 쓰기 · 준비 중
                    </Button>
                  )}
                </>
              )}
            </div>
          )}
        </>
      )}
    </ResultCard>
  );
}

/**
 * 원본 · 수정을 오가면 버튼 줄이 다른 버튼으로 바뀌어 누른 버튼이 사라진다.
 * 같은 줄의 첫 버튼으로 포커스를 옮긴다 (docs/ui-rules.md 10.2)
 */
function selectHere(event: MouseEvent<HTMLButtonElement>, select: () => void) {
  const row = event.currentTarget.parentElement;
  select();
  if (row) refocusWithin(row);
}

/** 마지막 카드의 안내: 수정을 보고 있으면 원본이 남는다는 것, 원본을 보고 있거나 이미 썼으면 견적에 무엇이 들어 있는지 */
function latestNote({
  number,
  applied,
  onOriginal,
}: {
  number: number;
  applied: boolean;
  onOriginal: boolean;
}): string {
  if (applied) return `견적에 ${versionObject(number)} 썼어요.`;
  if (onOriginal) return '견적에는 원본을 그대로 써요.';
  return `원본 파일은 그대로 있어요. ${versionObject(number)} 쓰면 다시 분석해서 금액을 계산해요.`;
}

/** 연산마다 한 줄의 배지. 오차는 마지막 줄 끝에 한 번만 붙인다 (와이어프레임 "… · 끝까지 · ±0.1mm") */
function OpBadges({ ops }: Readonly<{ ops: readonly ModelJobOperation[] }>) {
  // 오차는 고객이 정한 값을 맞춘 연산 뒤에 붙인다. 자리를 서버가 정하는 키링 구멍에는 붙이지 않는다
  const lastPrecise = ops
    .map((op) => op.op !== 'KEYRING_HOLE')
    .lastIndexOf(true);
  return (
    <ul className="grid gap-1.5">
      {ops.map((op, opIndex) => (
        // 연산은 순서가 곧 이름이라(같은 구멍이 둘일 수 있다) 순서로 나눈다
        <li key={`${opIndex}-${op.op}`} className="flex flex-wrap gap-1.5">
          {opBadges(op).map((text) => (
            <Badge key={text} icon={null}>
              {text}
            </Badge>
          ))}
          {opIndex === lastPrecise && (
            <Badge icon={null}>
              <span className="sr-only">오차 </span>±{mm(PRECISION_MM)}
            </Badge>
          )}
        </li>
      ))}
    </ul>
  );
}
