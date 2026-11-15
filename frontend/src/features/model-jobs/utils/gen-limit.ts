import type { TextToModelStep } from '../hooks/use-text-to-model';

/**
 * 말로 만들기는 견적 하나에 1개까지다 (2차 QA 묶음 ④ 5번, 2026-11-14 결정).
 * 모델 준비에서 AI 대화에 보낸 글이 어디로 가는지 정한다.
 * - new: 말로 만든 모델이 아직 없다. 무엇을 골랐든 새로 만든다
 * - gen: 말로 만드는 칩을 골랐다. 그 모델에 덧붙이거나 고친다
 * - blocked: 다른 칩(올린 파일 · 확정한 모델)을 골랐고 말로 만든 모델이 이미 있다. 올린 파일을 말로 고치는 기능은 없다
 */
export type GenSendTarget = 'new' | 'gen' | 'blocked';

/** 막을 때 입력창 아래 안내 (모양 · 문구는 팀에서 다시 정한다) */
export const GEN_LIMIT_TEXT = '최대 1개만 만들 수 있어요';

/** 확정하지 않은 말로 만든 모델이 있는데 '제작 조건 고르기'를 눌렀을 때 잠깐 띄우는 안내 */
export const GEN_CONFIRM_TEXT = '말로 만든 모델을 확정해주세요';

export function genSendTarget({
  made,
  genSelected,
}: {
  /** 말로 만든 모델이 있다: 확정 전 칩(만드는 중 · 확인 카드 포함)이나 확정해 넣은 품목 */
  made: boolean;
  /** 확정 전 말로 만드는 칩을 골랐다 */
  genSelected: boolean;
}): GenSendTarget {
  if (genSelected) return 'gen';
  return made ? 'blocked' : 'new';
}

const storageKey = (quoteNo: string) => `flickdone:model-jobs:${quoteNo}:made`;

/**
 * 확정('이 모양으로 진행')해 견적에 넣은 말로 만든 모델의 파일 id. 품목에는 말로 만들었다는 표시가 없어
 * 확정한 뒤에도 1개 제한을 지키려고 이 탭에 적어 둔다. 저장소를 못 쓰면(사생활 보호 모드 등) 없는 것으로 본다
 */
export function readMadeFile(quoteNo: string): string | null {
  try {
    return globalThis.sessionStorage.getItem(storageKey(quoteNo));
  } catch {
    return null;
  }
}

export function writeMadeFile(quoteNo: string, fileId: string) {
  try {
    globalThis.sessionStorage.setItem(storageKey(quoteNo), fileId);
  } catch {
    // 적지 못하면 이 탭에서 확정한 뒤 제한이 풀린다
  }
}

/**
 * 확정을 기다리는 말로 만들기가 있는지: 읽는 중 · 확인 카드 · 되물음 · 접수한 작업 · 다 만든 모양.
 * 하지 않는 요청(색 · 조건 · 거절) 답만 있으면 확정할 모델이 없어 막지 않는다('제작 조건 고르기' · 1개 제한)
 */
export function genPending(
  state: TextToModelStep,
  versionCount: number,
): boolean {
  if (versionCount > 0) return true;
  if (state.step === 'idle') return false;
  if (state.step === 'reply') {
    return state.interpretation.kind === 'NEEDS_CLARIFICATION';
  }
  return true;
}

const holdKey = (quoteNo: string) => `flickdone:model-jobs:${quoteNo}:prep`;

/**
 * 말로 만든 모델을 확정한 뒤 '제작 조건 고르기'를 누르기 전까지 모델 준비에 머문다는 표시.
 * 새로고침해도 모델 준비로 다시 연다(품목이 있어도). '제작 조건 고르기'로 지운다
 */
export function readPrepHold(quoteNo: string): boolean {
  try {
    return globalThis.sessionStorage.getItem(holdKey(quoteNo)) === '1';
  } catch {
    return false;
  }
}

export function writePrepHold(quoteNo: string, hold: boolean) {
  try {
    if (hold) globalThis.sessionStorage.setItem(holdKey(quoteNo), '1');
    else globalThis.sessionStorage.removeItem(holdKey(quoteNo));
  } catch {
    // 적지 못하면 새로고침 때 제작 조건으로 연다
  }
}
