'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { ArrowRight, Download } from 'lucide-react';
import { QuoteStatusBadge } from '@/components/status/status-badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { formatKstDateTime } from '@/lib/format';
import type { CatalogNames, QuoteSheet as Quote } from '../api/quote-sheet-api';
import { useQuoteSheet, useTimePassed } from '../hooks/use-quote-sheet';
import {
  isExpired,
  isReviewStatus,
  orderBlockedReason,
  revisionLabel,
} from '../utils/quote-sheet';
import { QuoteItemDetail } from './quote-item-detail';
import { QuoteItemList } from './quote-item-list';
import { QuoteSummary } from './quote-summary';

/** 주소의 견적 번호. 깨진 % 시퀀스면 그대로 써서 서버가 "찾을 수 없음"으로 답하게 한다 */
function decodeSegment(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * 05 견적서 · DFM 결과 (F2-02, F2-03, F2-07). 같은 주소에서 상태에 따라 나눈다
 * - DRAFT: 아직 견적을 받지 않았으니 제작 조건(/quotes/[quoteNo]/edit)으로 보낸다
 * - IN_REVIEW · REJECTED: 06 검토 중 · 반려 안내(F2-09, 별도 작업) 자리
 * - 그 밖: 견적서. AI 설명(F2-04)과 조건 바꾸기(05-2) 대화상자는 별도 작업
 */
export function QuoteSheet() {
  const { quoteNo } = useParams<{ quoteNo: string }>();
  const decoded = decodeSegment(quoteNo);
  // 다른 견적으로 옮기면 처음부터 불러온다
  return <QuoteSheetLoader key={decoded} quoteNo={decoded} />;
}

function QuoteSheetLoader({ quoteNo }: { quoteNo: string }) {
  const router = useRouter();
  const { state, reload } = useQuoteSheet(quoteNo);
  const editPath = `/quotes/${encodeURIComponent(quoteNo)}/edit`;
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
    return (
      <div role="alert" className="grid justify-items-start gap-3 py-12">
        <p className="text-body">{state.message}</p>
        {state.notFound ? (
          <Link href="/quotes" className={buttonVariants()}>
            내 견적 보기
          </Link>
        ) : (
          <Button onClick={reload}>다시 시도</Button>
        )}
      </div>
    );
  }
  if (isReviewStatus(state.quote.status)) {
    return <QuoteReviewPlaceholder quote={state.quote} />;
  }
  return <QuoteSheetContent quote={state.quote} names={state.names} />;
}

function QuoteHeading({ quote }: { quote: Quote }) {
  return (
    <header className="grid gap-1">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="text-page">
          견적서{' '}
          <span className="whitespace-nowrap tabular-nums">
            {quote.quoteNo}
          </span>
        </h1>
        <QuoteStatusBadge status={quote.status} />
      </div>
      <p className="text-body text-muted-foreground">
        {revisionLabel(quote.revisionNo)}
        {quote.expiresAt && (
          <>
            {' · 유효기간 '}
            <span className="tabular-nums">
              {formatKstDateTime(quote.expiresAt)}
            </span>
            까지
          </>
        )}
      </p>
    </header>
  );
}

// 06 검토 중 · 06-2 반려 안내 (F2-09)는 별도 작업에서 이 자리를 채운다
function QuoteReviewPlaceholder({ quote }: { quote: Quote }) {
  return (
    <div className="grid gap-4 py-6 md:py-8">
      <QuoteHeading quote={quote} />
      <p className="text-body">
        {quote.status === 'IN_REVIEW'
          ? (quote.review?.message ?? '운영자가 견적을 확인하고 있어요.')
          : '이 견적은 반려되었어요.'}
      </p>
    </div>
  );
}

function QuoteSheetContent({
  quote,
  names,
}: {
  quote: Quote;
  names: CatalogNames | null;
}) {
  const [selectedNo, setSelectedNo] = useState(quote.items[0]?.itemNo);
  const selected =
    quote.items.find((item) => item.itemNo === selectedNo) ?? quote.items[0];
  const expired = isExpired(quote, useTimePassed(quote.expiresAt));

  return (
    <div className="grid gap-6 py-6 md:py-8">
      <QuoteHeading quote={quote} />
      {expired && (
        <p className="rounded-card bg-warning-bg p-4 text-body text-warning">
          유효기간이 지난 견적이에요. 같은 파일로 다시 견적을 받아 주세요.
        </p>
      )}
      <div className="grid gap-6 lg:grid-cols-[14rem_minmax(0,1fr)] xl:grid-cols-[15rem_minmax(0,1fr)_20rem]">
        <QuoteItemList
          items={quote.items}
          names={names}
          selectedNo={selected?.itemNo}
          onSelect={setSelectedNo}
        />
        {selected ? (
          <QuoteItemDetail item={selected} names={names} />
        ) : (
          <p className="text-body text-muted-foreground">품목이 없어요.</p>
        )}
        <QuoteSummary
          quote={quote}
          showOrderWarnings={quote.status === 'QUOTED' && !expired}
        />
      </div>
      <QuoteSheetActions quote={quote} expired={expired} />
    </div>
  );
}

/** PDF(P1)는 준비 중, 조건 바꾸기(05-2)는 별도 작업이라 준비 중. 주문하기는 05-3으로 간다 */
function QuoteSheetActions({
  quote,
  expired,
}: {
  quote: Quote;
  expired: boolean;
}) {
  const blocked = orderBlockedReason(quote, expired);
  const orderPath = `/quotes/${encodeURIComponent(quote.quoteNo)}/order`;

  return (
    <div className="flex flex-col gap-3 border-t border-border pt-4 md:flex-row md:items-center">
      <p
        id="quote-order-note"
        className="flex-1 text-caption text-muted-foreground"
      >
        {blocked ?? '주문하기를 누르면 경고 확인과 주문 내용을 한 번 더 봐요.'}
      </p>
      <div className="flex flex-wrap gap-2 max-md:[&>*]:flex-1">
        <Button disabled>
          <Download aria-hidden="true" />
          PDF · 준비 중
        </Button>
        <Button disabled>조건 바꾸기 · 준비 중</Button>
        {expired ? (
          <Link
            href="/quote/new"
            className={buttonVariants({ variant: 'primary' })}
          >
            다시 견적 받기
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
    </div>
  );
}
