import { watchEventStream, type EventStreamWatch } from '@/lib/api';

/** 견적 변경 신호. 받으면 GET /quotes/{quoteNo}로 다시 읽는다 */
export type QuoteEvent = { type: 'QUOTE_UPDATED' };

/**
 * 견적 변경 신호 SSE (docs/api.md 5장 GET /quotes/{quoteNo}/events)를 열어 두고 끊기면 다시 연다(watchEventStream).
 * 분석 완료 · 실패, 검토 결과, 만료 때 `QUOTE_UPDATED`가 오고 30초마다 주석 줄(`: ping`)이 온다. 돌려준 함수로 닫는다
 */
export function watchQuoteEvents(
  quoteNo: string,
  {
    onEvent,
    ...handlers
  }: Omit<EventStreamWatch, 'onMessage'> & {
    onEvent: (event: QuoteEvent) => void;
  },
) {
  return watchEventStream(`/quotes/${encodeURIComponent(quoteNo)}/events`, {
    ...handlers,
    onMessage: (data) => {
      const event = parseQuoteEvent(data);
      if (event) onEvent(event);
    },
  });
}

function parseQuoteEvent(data: string): QuoteEvent | null {
  try {
    const parsed: unknown = JSON.parse(data);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'type' in parsed &&
      parsed.type === 'QUOTE_UPDATED'
    ) {
      return { type: parsed.type };
    }
  } catch {
    // 모르는 형식은 건너뛴다
  }
  return null;
}
