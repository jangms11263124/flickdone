import { useEffect, useState } from 'react';
import { fetchQuotes } from '../api/quote-list-api';

export type DraftQuotes = {
  /** 만들던(DRAFT) 견적 수 */
  count: number;
  /** 가장 최근에 만든 DRAFT 견적. 없으면 null */
  latestQuoteNo: string | null;
};

type Loaded = { owner: string; value: DraftQuotes };

/**
 * 만들던 견적 수와 가장 최근 것 (GET /quotes?status=DRAFT&size=1). 고객 헤더의 "만들던 견적"에서 쓴다.
 * owner(로그인한 고객 id)가 없으면 부르지 않는다. refreshKey(주소)가 바뀌면 다시 세고, 그동안은 앞의 값을 보여 준다.
 * 불러오기 전이거나 실패하면 null (헤더에서 숨긴다)
 */
export function useDraftQuotes(
  owner: string | null,
  refreshKey: string,
): DraftQuotes | null {
  const [loaded, setLoaded] = useState<Loaded | null>(null);

  useEffect(() => {
    if (!owner) return;
    const controller = new AbortController();
    fetchQuotes({ status: 'DRAFT', size: 1 }, controller.signal)
      .then((page) =>
        setLoaded({
          owner,
          value: {
            count: page.total,
            latestQuoteNo: page.items[0]?.quoteNo ?? null,
          },
        }),
      )
      .catch(() => {
        if (!controller.signal.aborted) setLoaded(null);
      });
    return () => controller.abort();
  }, [owner, refreshKey]);

  // 다른 계정으로 바뀌었으면 앞 계정의 값을 보여 주지 않는다
  return loaded?.owner === owner ? loaded.value : null;
}
