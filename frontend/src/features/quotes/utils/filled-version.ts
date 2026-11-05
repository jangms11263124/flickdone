/**
 * AI가 채운 뒤의 견적 판 (docs/screens.md 5장 34 · 46번).
 * 제작 조건 화면은 해석 결과를 받으면 바로 저장해 견적 판(baseVersion)이 바뀐다. 그대로 두면 새로고침 때
 * '해석 뒤 견적이 바뀜'으로 보여 마지막 질문을 숨기므로, 채운 저장이 모두 끝난 뒤 다시 읽은 서버의 판을 이 탭에 적어 두고 그 판이면 바뀌지 않은 것으로 본다.
 * 저장소를 못 쓰면(사생활 보호 모드 등) 없는 것으로 보고, 새로고침 뒤 질문만 숨는다
 */
export type FilledVersion = {
  /** 채운 해석 회차 */
  round: number;
  /** 채운 저장이 끝난 뒤의 견적 판 */
  baseVersion: string;
};

const key = (quoteNo: string) => `flickdone:interpret-filled:${quoteNo}`;

export function readFilledVersion(quoteNo: string): FilledVersion | null {
  try {
    const raw = globalThis.sessionStorage.getItem(key(quoteNo));
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (
      typeof value === 'object' &&
      value !== null &&
      'round' in value &&
      'baseVersion' in value &&
      typeof value.round === 'number' &&
      typeof value.baseVersion === 'string'
    ) {
      return { round: value.round, baseVersion: value.baseVersion };
    }
    return null;
  } catch {
    return null;
  }
}

export function writeFilledVersion(quoteNo: string, value: FilledVersion) {
  try {
    globalThis.sessionStorage.setItem(key(quoteNo), JSON.stringify(value));
  } catch {
    // 저장소를 못 쓰면 새로고침 뒤 질문만 숨는다
  }
}
