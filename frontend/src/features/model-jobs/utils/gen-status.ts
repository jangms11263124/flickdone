import type { BadgeTone } from '@/components/ui/badge';
import type { ModelJob } from '../api/model-jobs-api';
import type { TextToModelStep } from '../hooks/use-text-to-model';
import { jobPhase } from './job-progress';
import type { ModelVersion } from './model-versions';

/** 말로 만들기 모델 칩 이름이 아직 없을 때 (대상 이름을 모르면) */
export const GEN_CHIP_NAME = '대화로 만들기';

/**
 * 02 말로 만들기 모델 칩의 상태 (와이어프레임 v1.1 모델 칩 "아기 고양이 키링 · 확인 필요" · "확정 필요",
 * 아래 바 "아기 고양이 키링 모양을 확정해 주세요", S15P31D110-236).
 * - badge: 칩에 붙이는 배지
 * - todo: 아래 바 상태 줄에 붙이는 할 일. 있으면 견적 받기를 막는다(그 모양이 견적에 들어가지 않은 채 받지 않게)
 * 아무것도 하지 않은 빈 칩(추가 메뉴로 막 연 칩)은 막지 않는다
 */
export type GenStatus = {
  /** busy: 글 배지 대신 진행 중 표시(ProgressMark)를 둔다. 글은 화면 읽기 프로그램에만 읽힌다 */
  badge: { text: string; tone: BadgeTone; busy?: boolean };
  todo: string;
};

/** 칩 이름: 처음 모양의 대상 이름 ("아기 고양이 피규어"), 없으면 지금 해석의 대상, 그것도 없으면 '말로 만들기' */
export function genChipName(
  state: TextToModelStep,
  versions: readonly ModelVersion[],
): string {
  const fromVersion = versions[0]?.interpretation?.subjectKo;
  const fromState =
    'interpretation' in state ? state.interpretation?.subjectKo : undefined;
  return fromVersion ?? fromState ?? GEN_CHIP_NAME;
}

export function genStatus(
  state: TextToModelStep,
  job: ModelJob | null,
  versions: readonly ModelVersion[],
  name: string,
): GenStatus | null {
  const phase = state.step === 'job' && job ? jobPhase(job) : null;
  if (phase === 'queued' || phase === 'running') {
    return {
      badge: { text: '만드는 중', tone: 'plain', busy: true },
      todo: '모양을 다 만들 때까지 기다려주세요',
    };
  }
  if (phase === 'failed' && versions.length === 0) {
    return {
      badge: { text: '만들지 못함', tone: 'danger' },
      todo: '모양을 다시 만들거나 빼주세요',
    };
  }
  if (versions.length > 0) {
    return {
      badge: { text: '확정 필요', tone: 'warning' },
      todo: `${name === GEN_CHIP_NAME ? '만든' : name} 모양을 확정해주세요`,
    };
  }
  if (state.step === 'idle') return null;
  return {
    badge: { text: '확인 필요', tone: 'warning' },
    todo: '만들 내용을 확인해주세요',
  };
}
