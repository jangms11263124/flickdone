import type {
  DraftQuote,
  InterpretResult,
  QuoteInterpretation,
} from '../api/quotes-api';
import type { FilledVersion } from './filled-version';

/** 화면에 보일 AI 해석 상태 */
export type InterpretState = {
  /** 보일 결과. 이 화면에서 받은 결과가 없으면 견적 조회 응답으로 되살린 결과, 해석 전이거나 기다리는 중이면 null일 수 있다 */
  result: InterpretResult | null;
  /** result를 견적 조회 응답으로 되살렸는지. 되살린 결과에는 품목별 제안과 보낸 요청 글이 없다 */
  restored: boolean;
  /** 새로고침 전 · 다른 탭에서 보낸 해석이 아직 진행 중이다. 해석을 보내지 말고 견적을 다시 읽으며 기다린다 */
  waiting: boolean;
};

/**
 * 견적 조회 응답의 마지막 회차로 해석 결과를 만든다 (docs/api.md 5장 interpret "새로고침 때 되살리기").
 * 품목별 제안 · 누락 · 모순은 저장하지 않는 정책이라 비우고, 되물음은 받은 글 그대로 둔다(개인정보를 가린 값).
 * 회차 한도 · 직접 입력이면 더 물을 수 없어 질문 대신 직접 입력 안내를 보이게 질문을 비운다.
 * 해석 뒤 견적이 바뀌었으면(판이 다름) 지금 견적에 맞지 않는 질문일 수 있어 숨기고, 판을 모르면(null) 그대로 둔다.
 * 그 회차의 제안을 화면이 채워 바뀐 판(filled)이면 바뀌지 않은 것으로 본다 (docs/screens.md 5장 46번)
 */
export function restoredResult(
  saved: QuoteInterpretation,
  quote: DraftQuote,
  filled: FilledVersion | null = null,
): InterpretResult {
  const filledOnly =
    filled !== null &&
    filled.round === saved.round &&
    filled.baseVersion === quote.baseVersion;
  const changed =
    saved.baseVersion !== null &&
    saved.baseVersion !== quote.baseVersion &&
    !filledOnly;
  const manualInputRequired =
    saved.manualInputRequired || saved.roundLimitReached;
  return {
    items: [],
    common: { evidence: {} },
    missing: [],
    conflicts: [],
    questions: changed || manualInputRequired ? [] : saved.questions,
    flaggedKeywords: [],
    unboundCandidates: [],
    manualInputRequired,
    stale: saved.stale,
    roundLimitReached: saved.roundLimitReached,
    // 운영자 확인 여부는 해석이 견적에 저장한 값을 따른다
    needsReview: quote.needsReview,
    needs_review: quote.needsReview,
    round: saved.round,
    baseVersion: saved.baseVersion ?? quote.baseVersion,
    specUnreviewed: false,
  };
}

/**
 * 보일 해석 상태. 이 화면에서 받은 결과(received)에는 제안이 있으므로, 조회 응답이 더 나중 회차가 아니면 받은 결과를 보인다.
 * 조회 응답의 회차가 진행 중이면 기다리고(그동안 받은 결과가 있으면 그대로 둔다), 끝났으면 되살린다
 */
export function interpretState(
  quote: DraftQuote | null,
  received: InterpretResult | null,
  filled: FilledVersion | null = null,
): InterpretState {
  const saved = quote?.interpretation ?? null;
  if (!quote || !saved || (received && saved.round <= received.round)) {
    return { result: received, restored: false, waiting: false };
  }
  if (saved.inProgress) {
    return { result: received, restored: false, waiting: true };
  }
  return {
    result: restoredResult(saved, quote, filled),
    restored: true,
    waiting: false,
  };
}
