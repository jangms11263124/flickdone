import Link from 'next/link';
import { QuoteStatusBadge } from '@/components/status/status-badge';
import { Money } from '@/components/ui/amount';
import type { RecentQuotes as RecentQuotesData } from '../hooks/use-recent-quotes';
import {
  quoteListAction,
  quoteListPath,
  quoteValidity,
  recentExpiryText,
  recentQuoteNote,
  shownQuoteStatus,
  type QuoteListItem,
} from '../utils/quote-list';
import { QuoteValidity } from './quote-validity';

/**
 * 02 다시 온 고객의 최근 견적 이어 하기 (와이어프레임 02 빈 상태 · 다시 온 고객).
 * 처음 온 고객의 제작 조건 안내 자리에 둔다. 이어 할 견적만 오고(useRecentQuotes), 전체 보기는 08 견적 탭으로.
 * 상태는 글자만(할 일 · 문제만 색, docs/screens.md 5장 27번), 버튼은 할 일이 있는 견적에만(5장 26번)
 */
export function RecentQuotes({ quotes, loadedAt }: RecentQuotesData) {
  return (
    <section
      aria-labelledby="recent-quotes-title"
      className="grid content-start gap-4"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 id="recent-quotes-title" className="text-section">
          최근 견적 이어 하기
        </h2>
        {/* 카드 안 할 일 링크(이어 하기 · 주문하기)와 같은 모양 */}
        <Link
          href="/quotes"
          className="inline-flex min-h-11 items-center text-label font-semibold whitespace-nowrap text-primary hover:underline"
        >
          전체 보기
        </Link>
      </div>
      <ul className="grid gap-3">
        {quotes.map((quote) => (
          <RecentQuoteCard key={quote.quoteNo} quote={quote} now={loadedAt} />
        ))}
      </ul>
      <div className="grid gap-1 border-t border-border pt-6">
        <p className="text-title font-bold">
          새 파일을 올리면 AI가 조건을 채워드려요
        </p>
        <p className="text-label text-muted-foreground">
          재질 · 수량 · 후처리 · 희망 수령일을 요청 글에서 읽어 미리 골라 둬요.
        </p>
      </div>
    </section>
  );
}

/**
 * 최근 견적 한 장. 카드 어디를 눌러도 견적으로 가고, 할 일이 있으면(주문하기 · 이어 하기) 오른쪽 아래에 둔다.
 * 오른쪽 위는 금액이 있을 때만 쓰고, 오른쪽 아래 칸은 버튼이 없어도 유효기간 배지 높이를 지켜 카드 높이를 맞춘다.
 * 버튼의 누르는 영역(44px)은 위아래로 넘치게 두어 카드가 그만큼 높아지지 않게 한다 (AI 대화 칸에서 아래 인사가 밀리지 않게)
 */
function RecentQuoteCard({
  quote,
  now,
}: {
  quote: QuoteListItem;
  now: number;
}) {
  const status = shownQuoteStatus(quote, now);
  const action = quoteListAction(quote.quoteNo, status);
  const note = recentQuoteNote(status, quote);
  const validity = quoteValidity(status, quote.expiresAt, now);
  const expiry = validity && recentExpiryText(validity);

  return (
    <li className="relative grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 rounded-card border border-border bg-card px-4 py-3 transition-colors hover:bg-secondary">
      <p className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <Link
          href={quoteListPath(quote.quoteNo, status)}
          className="font-mono font-bold tabular-nums after:absolute after:inset-0 after:rounded-card hover:text-primary"
        >
          {quote.quoteNo}
        </Link>
        <QuoteStatusBadge status={status} className="text-label" />
      </p>
      <p className="text-right font-bold whitespace-nowrap">
        {quote.totalWithVat !== null && (
          <Money amount={quote.totalWithVat} currency={quote.currency} />
        )}
      </p>
      <p className="flex flex-wrap items-center gap-x-2 text-label text-muted-foreground">
        {note}
        {validity && expiry && (
          <>
            {note && <span aria-hidden="true">·</span>}
            <QuoteValidity
              validity={validity}
              label={expiry}
              className="text-label"
            />
          </>
        )}
      </p>
      <p className="flex min-h-7.5 items-center justify-end">
        {action && (
          <Link
            href={action.href}
            aria-label={`${quote.quoteNo} ${action.label}`}
            className="relative -my-2.5 inline-flex min-h-11 items-center text-label font-semibold whitespace-nowrap text-primary hover:underline"
          >
            {action.label}
          </Link>
        )}
      </p>
    </li>
  );
}
