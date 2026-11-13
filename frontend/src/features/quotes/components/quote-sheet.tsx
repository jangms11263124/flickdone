'use client';

import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { ArrowRight } from 'lucide-react';
import { useHeaderNavSection } from '@/components/layout/nav-section-store';
import { QuoteStatusBadge } from '@/components/status/status-badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import { refocusWithin } from '@/lib/focus';
import { formatKstDeadline } from '@/lib/format-date';
import { cn } from '@/lib/utils';
import { useInView } from '@/shared/hooks/use-in-view';
import { useKeepReadingPosition } from '@/shared/hooks/use-keep-reading-position';
import type { CatalogNames, QuoteSheet as Quote } from '../api/quote-sheet-api';
import { useQuoteEvents } from '../hooks/use-quote-events';
import {
  useQuoteSheet,
  useTimePassed,
  type QuoteSheetState,
} from '../hooks/use-quote-sheet';
import {
  EXPIRED_NOTICE,
  explanationsUpdated,
  isExpired,
  isReviewStatus,
  orderBlockedReason,
  QUOTE_REJECTED_TITLE,
  revisionLabel,
} from '../utils/quote-sheet';
import {
  decodeQuoteNo,
  quoteEditPath,
  quoteOrderPath,
} from '../utils/quote-route';
import { canDownloadQuotePdf } from '../utils/quote-pdf';
import { ConditionChangeDialog } from './condition-change-dialog';
import { QuoteItemDetail } from './quote-item-detail';
import { QuoteItemList } from './quote-item-list';
import { QuoteChanges } from './quote-changes';
import { QuoteLoadError } from './quote-load-error';
import { QuotePdfDownload } from './quote-pdf-download';
import { QuoteReview } from './quote-review';
import { QuoteSteps } from './quote-steps';
import { QuoteSummary } from './quote-summary';
import { ReviewDoneNotice } from './review-done-notice';
import {
  ABOVE_BOTTOM_BAR,
  barTotalClass,
  TotalLine,
  totalCaption,
} from './total-line';

// 품목 목록과 상세가 나란히 놓이는 너비(Tailwind lg). 그보다 좁으면 상세가 목록 아래에 있다
const SIDE_BY_SIDE = '(min-width: 64rem)';

/**
 * 05 견적서 · DFM 결과 (F2-02, F2-03, F2-07). 같은 주소에서 상태에 따라 나눈다
 * - DRAFT: 아직 견적을 받지 않았으니 제작 조건(/quotes/[quoteNo]/edit)으로 보낸다
 * - IN_REVIEW · REJECTED: 06 검토 중 · 06-2 반려 안내 (F2-09, QuoteReview)
 * - 그 밖: 견적서와 조건 바꾸기(05-2) 대화상자. DFM 설명은 견적을 받은 뒤 몇 초 안에 AI 문구로 바뀌면 변경 신호로 다시 읽는다(F2-04)
 * 위에 단계 표시(03 견적 확인)를 둔다. 견적 흐름 밖(검토 중 · 반려 · 이미 주문)과 DRAFT, 불러오는 중에는 뺀다
 */
export function QuoteSheet() {
  const { quoteNo } = useParams<{ quoteNo: string }>();
  const decoded = decodeQuoteNo(quoteNo);
  // 다른 견적으로 옮기면 처음부터 불러온다
  return <QuoteSheetLoader key={decoded} quoteNo={decoded} />;
}

function QuoteSheetLoader({ quoteNo }: { quoteNo: string }) {
  const { state, reload, replace, refresh } = useQuoteSheet(quoteNo);
  // 조건 바꾸기로 받은 차수. 화면 읽기 프로그램에 받았다고 알린다(화면에는 바뀐 차수 · 금액만, docs/screens.md 5장 82번)
  const [revisedNo, setRevisedNo] = useState<number | null>(null);
  const topRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  // 검토 중(06)이면 검토 결과, 견적 도착(05)이면 만료를 변경 신호로 바로 받는다 (docs/api.md 5장 GET /quotes/{quoteNo}/events)
  const live =
    state.status === 'ready' &&
    (state.quote.status === 'IN_REVIEW' || state.quote.status === 'QUOTED');
  const rememberReading = useKeepReadingPosition(state);
  useQuoteEvents(quoteNo, live, async () => {
    // 바뀐 본문에서 누르던 곳이 사라지면 새 본문의 첫 누를 곳으로 포커스를 옮긴다 (docs/ui-rules.md 10.2)
    const body = bodyRef.current;
    const focused = body?.contains(document.activeElement) ?? false;
    const current = state.status === 'ready' ? state.quote : null;
    const before = current?.status ?? null;
    const after = await refresh({
      // DFM 설명이 AI 문구로 바뀌어 위 카드가 길어져도 읽던 곳이 밀리지 않게 한다. 상태 · 차수가 바뀐 신호에는 쓰지 않는다 (docs/ui-rules.md 5.11)
      beforeApply: (next) => {
        if (current && explanationsUpdated(current, next))
          rememberReading(body);
      },
    });
    if (!after || after === before) return;
    setRevisedNo(null); // 받은 차수보다 새 상태를 알린다
    if (body && focused) refocusWithin(body);
  });
  // 받은 견적서로 바로 다시 그린다(검토로 넘어갔으면 06). 아래 바에서 열었으니 바뀐 차수 · 06 안내가 보이게 맨 위로 올린다
  const revise = (quote: Quote) => {
    replace(quote);
    setRevisedNo(quote.revisionNo);
    topRef.current?.scrollIntoView?.({ block: 'start' });
  };
  const reloadAll = () => {
    setRevisedNo(null);
    reload();
  };
  // 검토 중 · 반려 · 이미 주문한 견적은 고객이 이어 갈 단계가 없어 견적 흐름 밖이다(docs/screens.md 5장 10번).
  // 위 단계 표시를 빼고 헤더도 내 주문 · 견적으로 둔다(와이어프레임 06 · 06-2)
  const outOfFlow =
    state.status === 'ready' &&
    (isReviewStatus(state.quote.status) || state.quote.status === 'ACCEPTED');
  // 불러오는 중에는 어느 쪽인지 몰라 헤더는 직전 강조를 두고 단계 표시도 뺀다. 보였다 사라지지 않게
  const loading = state.status === 'loading';
  const navSection = outOfFlow ? 'history' : 'quote';
  // 불러오지 못해도 상태를 모르니 헤더는 직전 강조 그대로
  useHeaderNavSection(loading || state.status === 'error' ? null : navSection);
  // 05 견적서는 03 견적 확인. DRAFT는 제작 조건(02)으로 옮기는 중이라 뺀다
  const showSteps = !loading && state.status !== 'draft' && !outOfFlow;
  return (
    <>
      {/* 맨 위 기준점. 단계 표시는 06에서 빠져 그 자리에 둘 수 없다 */}
      <div ref={topRef} className="scroll-mt-16" />
      {showSteps && <QuoteSteps current="review" />}
      {/* 처음부터 있는 알림 영역. 05가 06으로 바뀌어도 남아 있어 받은 결과 · 신호로 바뀐 상태를 읽어 준다 */}
      <p role="status" className="sr-only">
        {state.status === 'ready' ? statusMessage(state, revisedNo) : ''}
      </p>
      <div ref={bodyRef} className="contents">
        <QuoteSheetBody
          quoteNo={quoteNo}
          state={state}
          reload={reloadAll}
          onRevised={revise}
        />
      </div>
    </>
  );
}

/** 알림 영역 문구: 조건 바꾸기로 받은 차수가 보이면 그 결과, 변경 신호로 상태가 바뀌었으면 그 결과 */
function statusMessage(
  state: Extract<QuoteSheetState, { status: 'ready' }>,
  revisedNo: number | null,
) {
  if (revisedNo === state.quote.revisionNo) return revisedMessage(state.quote);
  return state.liveFrom ? liveMessage(state.quote) : '';
}

/** 변경 신호로 바뀐 상태 (검토 결과 · 만료). 반려는 사유까지 읽는다 (06-2 안내 상자와 같은 글) */
function liveMessage(quote: Quote) {
  if (quote.status === 'QUOTED') return '운영자 확인이 끝났어요';
  if (quote.status === 'REJECTED') {
    const reason = quote.rejection?.reason;
    return reason
      ? `${QUOTE_REJECTED_TITLE}. 사유: ${reason}`
      : QUOTE_REJECTED_TITLE;
  }
  if (quote.status === 'EXPIRED') return '주문 기한이 지났어요';
  return '';
}

/** 조건 바꾸기로 받은 결과 */
function revisedMessage(quote: Quote) {
  return isReviewStatus(quote.status)
    ? '운영자가 확인하고 있어요'
    : `${revisionLabel(quote.revisionNo)}을 받았어요`;
}

function QuoteSheetBody({
  quoteNo,
  state,
  reload,
  onRevised,
}: {
  quoteNo: string;
  state: QuoteSheetState;
  reload: () => void;
  onRevised: (quote: Quote) => void;
}) {
  const router = useRouter();
  const editPath = quoteEditPath(quoteNo);
  const isDraft = state.status === 'draft';

  useEffect(() => {
    if (isDraft) router.replace(editPath);
  }, [isDraft, router, editPath]);

  if (state.status === 'loading' || state.status === 'draft') {
    return (
      <p role="status" className="py-12 text-body text-muted-foreground">
        {isDraft
          ? '제작 조건 화면으로 옮기는 중이에요'
          : '견적서를 불러오는 중이에요'}
      </p>
    );
  }
  if (state.status === 'error') {
    return <QuoteLoadError {...state} onRetry={reload} />;
  }
  if (isReviewStatus(state.quote.status)) {
    return <QuoteReview quote={state.quote} names={state.names} />;
  }
  return (
    <QuoteSheetContent
      quote={state.quote}
      approvedLive={state.liveFrom === 'IN_REVIEW'}
      names={state.names}
      reload={reload}
      onRevised={onRevised}
    />
  );
}

function QuoteHeading({
  quote,
  expired = false,
}: {
  quote: Quote;
  /** 화면을 연 채 유효기간이 지나면 배지도 만료로 바꾼다 */
  expired?: boolean;
}) {
  // 마감은 '주문 가능' 배지와 이어 읽힐 때만 쓴다. 만료 · 주문 완료 견적에는 무엇의 기한인지 알 수 없는 날짜만 남는다 (S15P31D110-379)
  const deadline =
    quote.status === 'QUOTED' && !expired ? quote.expiresAt : null;
  return (
    <header className="grid gap-1">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="text-page">
          견적서{' '}
          <span className="font-mono whitespace-nowrap tabular-nums">
            {quote.quoteNo}
          </span>
        </h1>
        <QuoteStatusBadge
          status={expired ? 'EXPIRED' : quote.status}
          icon={null}
        />
      </div>
      <p className="text-body text-muted-foreground">
        {/* 첫 견적의 '1차 견적'은 알려 주는 것이 없어 조건을 바꿔 다시 받은 견적(2차부터)에만 쓴다 */}
        {quote.revisionNo > 1 && revisionLabel(quote.revisionNo)}
        {deadline && (
          <>
            {/* 바로 위 '주문 가능' 배지와 이어 읽혀 마감 날짜만 쓴다 (S15P31D110-379) */}
            {quote.revisionNo > 1 && ' · '}
            <span className="tabular-nums">{formatKstDeadline(deadline)}</span>
            까지
          </>
        )}
      </p>
    </header>
  );
}

function QuoteSheetContent({
  quote,
  approvedLive,
  names,
  reload,
  onRevised,
}: {
  quote: Quote;
  /** 검토 중(06)을 보던 중에 승인 · 조정 신호로 바뀌었다. 바뀐 까닭을 알림 카드로 알린다 (docs/ui-rules.md 5.8) */
  approvedLive: boolean;
  names: CatalogNames | null;
  reload: () => void;
  onRevised: (quote: Quote) => void;
}) {
  const [selectedNo, setSelectedNo] = useState(quote.items[0]?.itemNo);
  const selected =
    quote.items.find((item) => item.itemNo === selectedNo) ?? quote.items[0];
  // 조건 바꾸기에서 서버가 만료라고 했으면(410) 시계가 아직이어도 만료로 둔다. 주문하기를 눌러야 알게 되지 않게
  // 그 차수에만 둔다. 다음 차수를 받으면 새 유효기간으로 다시 본다
  const [serverExpiredNo, setServerExpiredNo] = useState<number | null>(null);
  const timePassed = useTimePassed(quote.expiresAt);
  const expired =
    serverExpiredNo === quote.revisionNo || isExpired(quote, timePassed);
  const detailHeadingRef = useRef<HTMLHeadingElement>(null);
  const [noticeClosed, setNoticeClosed] = useState(false);
  const [cardTotalRef, cardTotalSeen] =
    useInView<HTMLDivElement>(ABOVE_BOTTOM_BAR);

  // 좁은 화면은 상세가 목록 아래라 골라도 바뀐 게 안 보인다. 바뀐 상세 제목으로 포커스와 스크롤을 옮긴다
  function selectItem(itemNo: number) {
    flushSync(() => setSelectedNo(itemNo));
    if (window.matchMedia(SIDE_BY_SIDE).matches) return;
    const heading = detailHeadingRef.current;
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: 'start' });
  }

  // 금액 카드의 경고 품목 번호에서 고르면 넓은 화면에서도 상세가 카드 위에 있을 수 있다(lg 두 칸).
  // 바뀐 상세 제목으로 포커스를 옮기고, 화면 위쪽 절반에 안 보이면 거기까지 올린다
  function showWarnedItem(itemNo: number) {
    flushSync(() => setSelectedNo(itemNo));
    const heading = detailHeadingRef.current;
    if (!heading) return;
    heading.focus({ preventScroll: true });
    const { top } = heading.getBoundingClientRect();
    if (top < 0 || top > window.innerHeight / 2)
      heading.scrollIntoView({ block: 'start' });
  }

  return (
    <div className="grid gap-6 pt-6 md:pt-8">
      <QuoteHeading quote={quote} expired={expired} />
      <QuoteChanges
        key={`${quote.quoteNo}:${quote.revisionNo}`}
        quote={quote}
        names={names}
      />
      {expired && (
        <p className="rounded-card bg-warning-bg p-4 text-body text-warning">
          <Sentences text={EXPIRED_NOTICE} />
        </p>
      )}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[14rem_minmax(0,1fr)] xl:grid-cols-[15rem_minmax(0,1fr)_20rem]">
        <QuoteItemList
          items={quote.items}
          names={names}
          selectedNo={selected?.itemNo}
          onSelect={selectItem}
        />
        {selected ? (
          <QuoteItemDetail
            item={selected}
            names={names}
            headingRef={detailHeadingRef}
          />
        ) : (
          <p className="text-body text-muted-foreground">품목이 없어요.</p>
        )}
        <QuoteSummary
          quote={quote}
          showOrderWarnings={quote.status === 'QUOTED' && !expired}
          onSelectItem={showWarnedItem}
          totalRef={cardTotalRef}
          actions={
            canDownloadQuotePdf(quote) && (
              <QuotePdfDownload quote={quote} onReload={reload} />
            )
          }
        />
      </div>
      <QuoteSheetActions
        quote={quote}
        expired={expired}
        selectedNo={selected?.itemNo}
        reload={reload}
        onRevised={onRevised}
        onExpired={() => setServerExpiredNo(quote.revisionNo)}
        notice={approvedLive && !noticeClosed && !expired}
        onCloseNotice={() => setNoticeClosed(true)}
        cardTotalSeen={cardTotalSeen}
      />
    </div>
  );
}

/**
 * 아래에 붙는 주문 영역 (02 제작 조건과 같은 sticky footer).
 * 조건 바꾸기(05-2)는 유효기간 안의 QUOTED 견적에만 보인다(API 5장 estimate · revisions). 05에서 고른 품목 탭으로 연다.
 * 견적서 PDF는 흐름 밖 행동이라 여기 두지 않고 견적 금액 카드 아래에 둔다(docs/screens.md 5장 78번). 주문하기는 05-3으로 간다
 */
function QuoteSheetActions({
  quote,
  expired,
  selectedNo,
  reload,
  onRevised,
  onExpired,
  notice,
  onCloseNotice,
  cardTotalSeen,
}: {
  quote: Quote;
  expired: boolean;
  selectedNo: number | undefined;
  reload: () => void;
  onRevised: (quote: Quote) => void;
  onExpired: () => void;
  /** 운영자 확인이 끝났다는 알림 카드를 아래 바 바로 위에 띄운다 */
  notice: boolean;
  onCloseNotice: () => void;
  /** 금액 카드 합계가 화면에 보이는지. 넓은 화면은 그동안 아래 바 합계를 숨긴다 */
  cardTotalSeen: boolean;
}) {
  const footerRef = useRef<HTMLElement>(null);
  // 보던 견적이 변경 신호로 만료되어도 조건 바꾸기는 남겨 둔다. 열려 있던 대화상자가 닫히지 않고 만료 안내로 바뀐다 (docs/ui-rules.md 2.14)
  const [wasQuoted, setWasQuoted] = useState(quote.status === 'QUOTED');
  if (quote.status === 'QUOTED' && !wasQuoted) setWasQuoted(true);
  const changeable =
    quote.status === 'QUOTED' || (wasQuoted && quote.status === 'EXPIRED');
  const blocked = orderBlockedReason(quote, expired);
  const orderPath = quoteOrderPath(quote.quoteNo);
  // 만료 안내는 위 배너에 있으니 여기서 되풀이하지 않는다. 주문을 막는 이유가 있을 때만 합계 아래에 적는다.
  // 경고 확인 · 비회원 로그인은 주문 확정(05-3)에서 이어지니 미리 말하지 않는다
  const note = expired ? null : blocked;
  return (
    // 내용은 본문 폭에 맞추고, 바탕 · 위 선만 화면 끝까지 칠한다(02 아래 바와 같은 border-image, 가로 스크롤을 만들지 않는다).
    // 본문 여백만큼(-mx)만 늘이면 넓은 화면에서 본문 폭 밖이 끊겨 보였다 (docs/ui-rules.md 2.5)
    <footer
      ref={footerRef}
      className="sticky bottom-0 z-10 grid gap-3 py-3 [border-image:linear-gradient(var(--color-border)_0_1px,var(--color-background)_0)_fill_0//0_100vmax] lg:flex lg:items-center lg:gap-4"
    >
      {notice && (
        <ReviewDoneNotice
          onDismiss={() => {
            onCloseNotice();
            // 닫기 단추가 사라지므로 아래 바의 첫 누를 곳으로 포커스를 옮긴다 (docs/ui-rules.md 10.2)
            if (footerRef.current) refocusWithin(footerRef.current);
          }}
        />
      )}
      {/* 만료된 견적은 주문할 수 없어 금액 대신 위 배너와 새 견적 받기만 둔다 */}
      {!expired && (
        <div className="grid min-w-0 gap-2 lg:flex-1">
          <SheetTotal quote={quote} hidden={cardTotalSeen} />
          {note && (
            <p id="quote-order-note" className="text-caption text-warning">
              <Sentences text={note} />
            </p>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-2 max-md:[&>*]:flex-1 lg:ml-auto">
        {changeable && (
          <ConditionChangeDialog
            quote={quote}
            initialItemNo={selectedNo}
            expired={expired}
            onReload={reload}
            onRevised={onRevised}
            onExpired={onExpired}
          />
        )}
        {expired ? (
          <Link
            href="/quote/new"
            className={buttonVariants({ variant: 'primary' })}
          >
            새 견적 받기
          </Link>
        ) : blocked ? (
          <Button
            variant="primary"
            disabled
            aria-describedby="quote-order-note"
          >
            주문하기
          </Button>
        ) : (
          <Link
            href={orderPath}
            className={buttonVariants({ variant: 'primary' })}
          >
            주문하기
            <ArrowRight aria-hidden="true" />
          </Link>
        )}
      </div>
    </footer>
  );
}

/**
 * 아래 바 왼쪽: 합계(부가세 포함) · 예상 납기. 휴대폰은 금액 카드가 두세 화면 아래라 주문하기 옆에서 금액을 본다.
 * 02 아래 바(EstimateTotal)와 같은 합계 줄(TotalLine)을 쓴다. 넓은 화면에서 금액 카드 합계가 보이면 숨긴다(hidden)
 */
function SheetTotal({ quote, hidden }: { quote: Quote; hidden: boolean }) {
  const { summary } = quote;
  const due = summary.partial ? null : summary.expectedDueDate;
  return (
    <div className={cn('grid min-w-0 gap-0.5', barTotalClass(hidden))}>
      <TotalLine
        label={summary.partial ? '부분 합계' : '합계'}
        amount={summary.totalWithVat}
        // 넓은 화면은 칸이 버튼 앞까지 늘어나 이름 · 금액을 붙여 둔다
        className="lg:justify-start lg:gap-3"
      />
      <p className="text-caption text-muted-foreground">{totalCaption(due)}</p>
    </div>
  );
}
