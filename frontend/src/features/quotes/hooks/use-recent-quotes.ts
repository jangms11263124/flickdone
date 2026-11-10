'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { fetchQuotes } from '../api/quote-list-api';
import {
  isResumableQuote,
  shownQuoteStatus,
  type QuoteListItem,
} from '../utils/quote-list';

/** 02 다시 온 고객에게 보여 줄 최근 견적 수 (와이어프레임 02) */
const RECENT_QUOTES_SIZE = 3;
/** 이어 할 견적을 고를 최근 견적 수 (한 페이지 기본값). 이보다 오래된 견적은 08 견적 탭에서 본다 */
const RECENT_QUOTES_SCAN = 20;

export type RecentQuotes = {
  /** 이어 할 견적, 최신 생성순. 비어 있으면 처음 온 고객으로 본다 */
  quotes: QuoteListItem[];
  /** 받은 시각. 유효기간 문구를 렌더링 밖에서 정한 시각으로 계산한다 */
  loadedAt: number;
  /**
   * 다시 불러온다(견적 버리기 뒤). discardedQuoteNo를 주면 다시 부르지 못해도 그 견적은 목록에서 뺀다.
   * 로그인한 고객의 목록에만 있다
   */
  refresh?: (discardedQuoteNo?: string) => Promise<void>;
};

type Loaded = RecentQuotes & { owner: string };

// 로그인한 고객이 아니거나 불러오지 못하면 처음 온 고객과 같게 본다
const NONE: RecentQuotes = { quotes: [], loadedAt: 0 };

// 받은 목록에서 이어 할 견적만 골라 앞에서부터
function pickRecent(items: QuoteListItem[], loadedAt: number) {
  return items
    .filter((quote) => isResumableQuote(shownQuoteStatus(quote, loadedAt)))
    .slice(0, RECENT_QUOTES_SIZE);
}

/**
 * 최근 견적 중 이어 할 것(작성 중 · 검토 중 · 견적 도착) 3개까지. 02 모델 준비의 "최근 견적 이어 하기"에서 쓴다.
 * 목록 API는 상태를 하나만 고르므로 최근 20개(GET /quotes?size=20, 최신 생성순)를 받아 고른다.
 * 주문됨 · 반려 · 만료는 이어 할 일이 없어 빼고 08 견적 탭에서 본다 (docs/screens.md 5장 28번).
 * owner(로그인한 고객 id)가 없으면 부르지 않는다. 불러오는 중이면 null(아직 모름), 실패하면 빈 목록
 */
export function useRecentQuotes(owner: string | null): RecentQuotes | null {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  // 계정이 바뀌면(로그아웃 뒤 다시 로그인 포함) 받은 값을 버린다. 렌더 중에 앞 값과 비교해 맞춘다
  const [requestedOwner, setRequestedOwner] = useState(owner);
  if (requestedOwner !== owner) {
    setRequestedOwner(owner);
    setLoaded(null);
  }

  useEffect(() => {
    if (!owner) return;
    const controller = new AbortController();
    const keep = (items: QuoteListItem[]) => {
      if (controller.signal.aborted) return;
      const loadedAt = Date.now();
      setLoaded({ owner, quotes: pickRecent(items, loadedAt), loadedAt });
    };
    fetchQuotes({ size: RECENT_QUOTES_SCAN }, controller.signal).then(
      (page) => keep(page.items),
      () => keep([]),
    );
    return () => controller.abort();
  }, [owner]);

  // 버린 뒤에는 처음 온 고객처럼 비우지 않는다. 다시 부르지 못하면 버린 견적만 빼고 둔다.
  // 그사이 다른 계정의 목록을 받았으면 덮지 않는다(계정이 바뀌는 중이면 그 계정의 첫 목록이 다시 덮는다)
  const refresh = useCallback(
    async (discardedQuoteNo?: string) => {
      if (!owner) return;
      try {
        const page = await fetchQuotes({ size: RECENT_QUOTES_SCAN });
        const loadedAt = Date.now();
        const quotes = pickRecent(page.items, loadedAt);
        setLoaded((now) =>
          now === null || now.owner === owner
            ? { owner, quotes, loadedAt }
            : now,
        );
      } catch {
        if (!discardedQuoteNo) return;
        setLoaded((now) =>
          now?.owner === owner
            ? {
                ...now,
                quotes: now.quotes.filter(
                  (quote) => quote.quoteNo !== discardedQuoteNo,
                ),
              }
            : now,
        );
      }
    },
    [owner],
  );

  const shown = useMemo(
    () => (loaded ? { ...loaded, refresh } : null),
    [loaded, refresh],
  );

  if (!owner) return NONE;
  // 취소가 늦어 앞 계정의 응답이 들어와도 보이지 않는다
  return shown?.owner === owner ? shown : null;
}
