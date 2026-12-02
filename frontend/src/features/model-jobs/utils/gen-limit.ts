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

const modelKey = (scope: string) => `flickdone:model-jobs:${scope}:model`;

/** 확정한 말로 만든 모델: 등록한 파일과 그 모양을 만든 작업 · 칩 이름 */
export type MadeModel = { fileId: string; jobId: string; name: string };

const isMadeModel = (value: unknown): value is MadeModel =>
  typeof value === 'object' &&
  value !== null &&
  'fileId' in value &&
  typeof value.fileId === 'string' &&
  'jobId' in value &&
  typeof value.jobId === 'string' &&
  'name' in value &&
  typeof value.name === 'string';

/**
 * 확정한 말로 만든 모델을 이 탭에 적어 둔 것. scope는 견적을 만들기 전 첫 화면이면 NEW_QUOTE_SCOPE, 만든 뒤면 견적 번호다.
 * 첫 화면은 새로고침해도 확정한 모델 칩을 되살리고, 제작 조건 화면은 큰 파일의 분석이 끝나기 전에 확정할 때 보던 모양을 보인다(3차 QA 2번).
 * 저장소를 못 쓰거나 모르는 형식이면 없는 것으로 본다
 */
export function readMadeModel(scope: string): MadeModel | null {
  try {
    const raw = globalThis.sessionStorage.getItem(modelKey(scope));
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    return isMadeModel(value) ? value : null;
  } catch {
    return null;
  }
}

/** 적거나(model) 지운다(null) */
export function writeMadeModel(scope: string, model: MadeModel | null) {
  try {
    if (model)
      globalThis.sessionStorage.setItem(modelKey(scope), JSON.stringify(model));
    else globalThis.sessionStorage.removeItem(modelKey(scope));
  } catch {
    // 적지 못하면 이 탭에서 새로고침할 때 잃는다
  }
}
