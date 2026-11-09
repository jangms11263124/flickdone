'use client';

import { useId } from 'react';
import Link from 'next/link';
import { QuoteStatusBadge } from '@/components/status/status-badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import { formatKstDateTime, formatQuantity } from '@/lib/format';
import { cn } from '@/lib/utils';
import type {
  CatalogNames,
  QuoteSheet as Quote,
  QuoteSheetItem,
} from '../api/quote-sheet-api';
import { useRequote } from '../hooks/use-requote';
import { itemConditions, revisionLabel } from '../utils/quote-sheet';
import { expectedReplyText, reviewTargetNos } from '../utils/quote-review';
import { replyAt } from '../utils/review-timeline';
import { ItemTitle } from './item-title';
import { ReviewTimeline } from './review-timeline';

// 승인 · 조정 · 반려되면 BE가 회원에게 결과 메일을 보낸다 (review-task.service notifyCustomer).
// 반려 사유는 응답의 rejection.reason(반려 메일과 같은 글)으로 보이고, 사유가 없을 때만 메일 안내를 남긴다 (docs/api.md 5장, S15P31D110-286)
const NOTICE = {
  IN_REVIEW: {
    title: '운영자가 확인하고 있어요',
    description: '확인이 끝나면 메일로 알려드릴게요.',
    className: 'bg-warning-bg',
    titleClassName: 'text-warning',
  },
  REJECTED: {
    title: '견적이 반려됐어요',
    description: '메일로 보낸 반려 사유를 확인하고 새 견적을 받아주세요.',
    className: 'bg-danger-bg',
    titleClassName: 'text-danger',
  },
};

/**
 * 06 검토 중 안내 · 06-2 반려 안내 (F2-09). 05 견적서와 같은 주소에서 IN_REVIEW · REJECTED일 때 보인다.
 * 견적 흐름 밖이라 위 단계 표시 없이 헤더는 내 주문 · 견적(quote-sheet.tsx). 견적 받기 직후 한 번 보고 나면 내 견적에서 다시 연다.
 * 제목줄은 05와 같게 두어 상태가 바뀌어도 같은 자리에서 배지만 바뀌고, 상태는 그 아래 상태 색 안내로 크게 알린다.
 * 읽는 순서대로 제목 → 안내(반려면 사유 · 회신 시각) → 진행 상황 → 품목 → 나가는 버튼.
 * 와이어프레임과 다른 점은 docs/screens.md 5장 23 · 95 · 96번
 */
export function QuoteReview({
  quote,
  names,
}: {
  quote: Quote;
  names: CatalogNames | null;
}) {
  const rejected = quote.status === 'REJECTED';
  const notice = NOTICE[rejected ? 'REJECTED' : 'IN_REVIEW'];
  const reply = rejected ? null : expectedReplyText(quote.review);
  const reason = rejected ? (quote.rejection?.reason ?? null) : null;
  const repliedAt = rejected ? replyAt(quote) : null;

  return (
    <div className="grid gap-6 pt-6 pb-10 md:pt-8 md:pb-12">
      <header className="grid gap-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className="text-page">
            견적서{' '}
            <span className="font-mono whitespace-nowrap tabular-nums">
              {quote.quoteNo}
            </span>
          </h1>
          {/* 05 제목줄과 같게 아이콘 없이 글자만 */}
          <QuoteStatusBadge status={quote.status} icon={null} />
        </div>
        <p className="text-body text-muted-foreground">
          {revisionLabel(quote.revisionNo)}
        </p>
      </header>
      <section
        aria-labelledby="review-notice-title"
        className={cn('grid gap-1 rounded-card p-5 md:p-6', notice.className)}
      >
        <h2
          id="review-notice-title"
          className={cn('text-title font-semibold', notice.titleClassName)}
        >
          {notice.title}
        </h2>
        {reason ? (
          <div className="grid gap-1 pt-1">
            <p className="text-label text-muted-foreground">반려 사유</p>
            {/* 운영자가 적은 줄바꿈을 살리고, 띄어쓰기 없이 긴 낱말(파일 이름 · 주소)도 상자 안에서 줄을 바꾼다. 줄이지 않고 다 보인다 */}
            <p className="text-body whitespace-pre-line text-foreground wrap-anywhere">
              {reason}
            </p>
          </div>
        ) : (
          <p className="text-body text-foreground">{notice.description}</p>
        )}
        {reply && (
          <p className="text-body text-foreground">
            예상 회신{' '}
            <span className="font-semibold tabular-nums">{reply}</span>
          </p>
        )}
        {repliedAt && (
          <p className="text-body text-foreground">
            회신{' '}
            <time dateTime={repliedAt} className="font-semibold tabular-nums">
              {formatKstDateTime(repliedAt)}
            </time>
          </p>
        )}
      </section>
      <ReviewTimeline quote={quote} />
      <ReviewItems quote={quote} names={names} rejected={rejected} />
      {rejected ? <RejectedActions quote={quote} /> : <ReviewActions />}
    </div>
  );
}

const ACTIONS = 'grid grid-cols-2 gap-2 md:flex md:justify-end';

/** 검토 중에는 기다리는 것이 할 일이라 앞세울 버튼이 없다. 새 견적을 권하는 것처럼 보이지 않게 둘 다 보조 버튼 */
function ReviewActions() {
  return (
    <div className={ACTIONS}>
      <Link href="/quotes" className={buttonVariants()}>
        내 견적 보기
      </Link>
      <Link href="/quote/new" className={buttonVariants()}>
        새 견적 받기
      </Link>
    </div>
  );
}

/** 반려되면 같은 파일로 다시 받는 것을 앞세운다. 휴대폰은 위 두 칸, 아래 한 줄 전체가 주 버튼 */
function RejectedActions({ quote }: { quote: Quote }) {
  const { requote, requoting, error } = useRequote(quote);
  const errorId = useId();
  return (
    <div className="grid gap-3">
      <div className={ACTIONS}>
        <Link href="/quotes" className={buttonVariants()}>
          내 견적 보기
        </Link>
        <Link href="/quote/new" className={buttonVariants()}>
          새 견적 받기
        </Link>
        <Button
          variant="primary"
          onClick={requote}
          loading={requoting}
          loadingText="새 견적 만드는 중"
          aria-describedby={error ? errorId : undefined}
          className="col-span-2"
        >
          같은 파일로 다시 받기
        </Button>
      </div>
      {error && (
        <p
          id={errorId}
          role="alert"
          className="text-label text-danger md:text-right"
        >
          <Sentences text={error} />
        </p>
      )}
    </div>
  );
}

function ReviewItems({
  quote,
  names,
  rejected,
}: {
  quote: Quote;
  names: CatalogNames | null;
  rejected: boolean;
}) {
  // 반려된 견적은 검토 대상을 다시 보여 주지 않는다 (review는 IN_REVIEW일 때만 온다)
  const targets = rejected ? new Set<number>() : reviewTargetNos(quote);
  return (
    <section aria-labelledby="review-items-title" className="grid gap-3">
      <div className="grid gap-1">
        <h2 id="review-items-title" className="text-title font-semibold">
          견적 품목{' '}
          <span className="font-normal text-muted-foreground">
            {quote.items.length}개
          </span>
        </h2>
        {!rejected && (
          <p className="text-body text-muted-foreground">
            {targets.size > 0
              ? '검토 대상 품목이 있어 견적 전체를 함께 확인해요.'
              : '견적 전체를 확인하고 있어요.'}
          </p>
        )}
      </div>
      <ul
        aria-labelledby="review-items-title"
        className="divide-y divide-border overflow-hidden rounded-card border border-border bg-card"
      >
        {quote.items.map((item) => (
          <ReviewItemRow
            key={item.itemNo}
            item={item}
            names={names}
            target={targets.has(item.itemNo)}
          />
        ))}
      </ul>
    </section>
  );
}

/**
 * 검토 대상 품목은 줄 전체를 연한 경고색으로 칠하고 '검토 대상'을 쓴다(휴대폰은 이름 아래, 넓으면 오른쪽).
 * 장식 아이콘은 쓰지 않는다 (docs/screens.md 5장 19번)
 */
function ReviewItemRow({
  item,
  names,
  target,
}: {
  item: QuoteSheetItem;
  names: CatalogNames | null;
  target: boolean;
}) {
  const { quantity } = item.options;
  const conditions = [
    ...itemConditions(item.options, names),
    quantity === null ? null : formatQuantity(quantity),
  ].filter((part) => part !== null);
  return (
    <li
      data-review-target={target || undefined}
      className={cn(
        'grid gap-1 p-3 md:flex md:items-center md:gap-3',
        target && 'bg-warning-bg',
      )}
    >
      <div className="grid min-w-0 flex-1 gap-1">
        <ItemTitle item={item} className="text-label font-semibold" />
        {conditions.length > 0 && (
          <p className="text-caption text-muted-foreground">
            {conditions.join(' · ')}
          </p>
        )}
      </div>
      {target && (
        <span className="shrink-0 text-caption font-semibold text-warning">
          검토 대상
        </span>
      )}
    </li>
  );
}
