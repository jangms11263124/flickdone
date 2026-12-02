'use client';

import { useEffect, useId, useState } from 'react';
import Link from 'next/link';
import { ChevronDown } from 'lucide-react';
import { QuoteStatusBadge } from '@/components/status/status-badge';
import { RenameFileButton } from '@/features/files/components/rename-file';
import { dfmCheckDisplay } from '@/components/status/status-display';
import { Button, buttonVariants } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import { formatQuantity } from '@/lib/format';
import { formatKstShortDateTime } from '@/lib/format-date';
import { cn } from '@/lib/utils';
import type {
  CatalogNames,
  DfmCheck,
  QuoteSheet as Quote,
  QuoteSheetItem,
} from '../api/quote-sheet-api';
import { useRequote } from '../hooks/use-requote';
import {
  customerMeasureText,
  dfmRuleName,
  itemConditions,
  itemTitle,
  QUOTE_REJECTED_TITLE,
  revisionLabel,
} from '../utils/quote-sheet';
import {
  expectedReply,
  reviewDfm,
  reviewTargetNos,
} from '../utils/quote-review';
import { replyAt } from '../utils/review-timeline';
import { ItemTitle } from './item-title';
import { ReviewTimeline } from './review-timeline';

// 승인 · 조정 · 반려되면 BE가 회원에게 결과 메일을 보낸다 (review-task.service notifyCustomer).
// 반려 사유는 응답의 rejection.reason(반려 메일과 같은 글)으로 보이고, 사유가 없을 때만 메일 안내를 남긴다 (docs/api.md 5장, S15P31D110-286)
const NOTICE = {
  IN_REVIEW: {
    title: '운영자가 확인하고 있어요',
    description: '확인이 끝나면 메일로 알려드릴게요.',
    // 정상적인 기다림이라 경고색이 아니라 진행 중(타임라인)과 같은 파랑. 아래 검토 대상 줄(경고색)과도 나뉜다
    className: 'bg-info-bg',
    titleClassName: 'text-info',
  },
  REJECTED: {
    title: QUOTE_REJECTED_TITLE,
    description: '메일로 보낸 사유를 확인하고 새 견적을 받아주세요.',
    className: 'bg-danger-bg',
    titleClassName: 'text-danger',
  },
};

/**
 * 06 검토 중 안내 · 06-2 반려 안내 (F2-09). 05 견적서와 같은 주소에서 IN_REVIEW · REJECTED일 때 보인다.
 * 견적 흐름 밖이라 위 단계 표시 없이 헤더는 내 주문 · 견적(quote-sheet.tsx). 견적 받기 직후 한 번 보고 나면 내 견적에서 다시 연다.
 * 제목줄은 05와 같게 두어 상태가 바뀌어도 같은 자리에서 배지만 바뀌고, 상태는 그 아래 상태 색 안내로 크게 알린다.
 * 읽는 순서대로 제목 → 안내(반려면 사유 · 회신 시각) → 진행 상황 → 품목(검토 중이면 검토 이유) → 나가는 버튼.
 * 와이어프레임과 다른 점은 docs/screens.md 5장 23 · 95 · 96 · 111 ~ 113번
 */
export function QuoteReview({
  quote,
  names,
  onRenamed,
}: Readonly<{
  quote: Quote;
  names: CatalogNames | null;
  /** 파일 이름을 바꾼 뒤 견적서를 다시 읽는다 (4차 QA 8번) */
  onRenamed?: () => void;
}>) {
  const rejected = quote.status === 'REJECTED';
  const notice = NOTICE[rejected ? 'REJECTED' : 'IN_REVIEW'];
  const reply = useExpectedReply(rejected ? null : quote.review);
  const reason = rejected ? (quote.rejection?.reason ?? null) : null;
  const repliedAt = rejected ? replyAt(quote) : null;

  return (
    <div className="grid gap-6 pt-6 pb-10 md:pt-8 md:pb-12">
      <header className="grid gap-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {/* 아직 가격이 없어 '견적서'가 아니다. 고객이 보낸 요청이 검토 · 반려된 것이라 '견적 요청' */}
          <h1 className="text-page">
            견적 요청{' '}
            <span className="font-mono whitespace-nowrap tabular-nums">
              {quote.quoteNo}
            </span>
          </h1>
          {/* 05 제목줄과 같게 아이콘 없이 글자만 */}
          <QuoteStatusBadge status={quote.status} icon={null} />
        </div>
        {/* 첫 견적의 '1차 견적'은 알려 주는 것이 없어 2차부터 쓴다(05 제목줄과 같게) */}
        {quote.revisionNo > 1 && (
          <p className="text-body text-muted-foreground">
            {revisionLabel(quote.revisionNo)}
          </p>
        )}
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
            <p className="text-label text-muted-foreground">사유</p>
            {/* 운영자가 적은 줄바꿈을 살리고, 띄어쓰기 없이 긴 낱말(파일 이름 · 주소)도 상자 안에서 줄을 바꾼다. 줄이지 않고 다 보인다 */}
            <p className="text-body whitespace-pre-line text-foreground wrap-anywhere">
              {reason}
            </p>
          </div>
        ) : (
          <p className="text-body text-foreground">{notice.description}</p>
        )}
        {reply &&
          (reply.late ? (
            <p className="text-body font-semibold text-foreground">
              {reply.text}
            </p>
          ) : (
            <p className="text-body text-foreground">
              예상 회신{' '}
              <span className="font-semibold tabular-nums">{reply.text}</span>
            </p>
          ))}
        {repliedAt && (
          <p className="text-body text-foreground">
            회신{' '}
            <time dateTime={repliedAt} className="font-semibold tabular-nums">
              {formatKstShortDateTime(repliedAt)}
            </time>
          </p>
        )}
      </section>
      {/* 반려면 할 일(다시 받기)이 사유 바로 다음이다. 휴대폰에서 진행 상황 · 품목 아래로 밀리지 않게 안내 바로 아래에 둔다 */}
      {rejected && <RejectedActions quote={quote} />}
      <ReviewTimeline quote={quote} />
      <ReviewItems
        quote={quote}
        names={names}
        rejected={rejected}
        onRenamed={onRenamed}
      />
      {!rejected && <ReviewActions />}
    </div>
  );
}

// setTimeout이 받는 가장 긴 기다림(약 24.8일). 그보다 멀면 기다리지 않는다(그 전에 다시 열거나 새로 받는다)
const MAX_TIMER_MS = 2 ** 31 - 1;

/** 예상 회신. 화면을 띄워 둔 채 그 시각이 지나면 '예상보다 늦어지고 있어요.'로 바꾼다 */
function useExpectedReply(review: Quote['review']) {
  const [now, setNow] = useState(() => Date.now());
  const reply = expectedReply(review, now);
  const at = review?.expectedReplyAt;
  const waiting = reply !== null && !reply.late;
  useEffect(() => {
    if (!waiting || !at) return;
    const wait = Date.parse(at) - Date.now();
    if (wait > MAX_TIMER_MS) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, wait) + 1);
    return () => clearTimeout(timer);
  }, [waiting, at]);
  return reply;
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

/**
 * 반려 사유는 보통 파일을 고쳐 다시 올리라는 것이라 '고친 파일 올리기'(새 견적 02)를 주 버튼으로 앞세우고,
 * 같은 파일로 다시 받기는 보조로 둔다. '새 견적 받기'는 같은 곳으로 가서 뺐다 (S15P31D110-310, 11-10 민석이 안 A로 정함).
 * 휴대폰은 위 두 칸, 아래 한 줄 전체가 주 버튼
 */
function RejectedActions({ quote }: Readonly<{ quote: Quote }>) {
  const { requote, requoting, error } = useRequote(quote);
  const errorId = useId();
  return (
    <div className="grid gap-3">
      <div className={ACTIONS}>
        <Link href="/quotes" className={buttonVariants()}>
          내 견적 보기
        </Link>
        <Button
          onClick={requote}
          loading={requoting}
          loadingText="새 견적 만드는 중"
          aria-describedby={error ? errorId : undefined}
        >
          같은 파일로 다시 받기
        </Button>
        <Link
          href="/quote/new"
          className={cn(buttonVariants({ variant: 'primary' }), 'col-span-2')}
        >
          고친 파일 올리기
        </Link>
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
  onRenamed,
}: Readonly<{
  quote: Quote;
  names: CatalogNames | null;
  rejected: boolean;
  onRenamed?: () => void;
}>) {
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
            onRenamed={onRenamed}
          />
        ))}
      </ul>
    </section>
  );
}

/**
 * 검토 대상 품목은 줄 전체를 연한 경고색으로 칠하고 '검토 대상'을 쓴다(휴대폰은 이름 아래, 넓으면 오른쪽).
 * DFM 규칙(제작 어려움 · 경고)에 걸렸으면 그 자리를 '검토 이유 보기' 버튼으로 두고, 누르면 줄 안에 규칙을 펼친다.
 * 펼칠 규칙 없이 판정만 있으면(자동 검사를 못 함 등) '검토 대상' 아래 한 줄로 바로 보인다. 제작 어려움인데 경고 규칙만 있으면 버튼과 그 한 줄을 같이 둔다.
 * 반려된 견적은 어느 품목 때문인지 응답에 없어 보이지 않는다 (docs/ui-rules.md 5.12, docs/screens.md 5장 111 ~ 113번).
 * 장식 아이콘은 쓰지 않는다 (5장 19번)
 */
function ReviewItemRow({
  item,
  names,
  target,
  onRenamed,
}: Readonly<{
  item: QuoteSheetItem;
  names: CatalogNames | null;
  target: boolean;
  onRenamed?: () => void;
}>) {
  // 신호로 설명이 AI 문구로 바뀌어도 줄은 그대로 남아(key=itemNo) 펼친 상태를 지킨다
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const panelId = useId();
  const { quantity } = item.options;
  const conditions = [
    ...itemConditions(item.options, names),
    quantity === null ? null : formatQuantity(quantity),
  ].filter((part) => part !== null);
  const dfm = target ? reviewDfm(item.dfm) : null;
  const foldable = dfm !== null && dfm.issues.length > 0;
  return (
    <li
      data-review-target={target || undefined}
      className={cn('grid gap-2 p-3', target && 'bg-warning-bg')}
    >
      <div className="grid gap-1 md:flex md:items-center md:gap-3">
        <div className="grid min-w-0 flex-1 gap-1">
          {/* 버튼이 이어 읽을 품목 이름. 감싼 칸도 줄 수 있어야 긴 이름이 가운데를 줄인다 (docs/ui-rules.md 4.2) */}
          <div className="flex min-w-0 items-center gap-1">
            <div id={titleId} className="min-w-0">
              <ItemTitle item={item} className="text-label font-semibold" />
            </div>
            {onRenamed && (
              <RenameFileButton
                name={item.file.name ?? itemTitle(item)}
                fileId={item.file.fileId}
                onRenamed={onRenamed}
                className="shrink-0"
              />
            )}
          </div>
          {conditions.length > 0 && (
            <p className="text-caption text-muted-foreground">
              {conditions.join(' · ')}
            </p>
          )}
        </div>
        {foldable ? (
          // 32px로 보이고 누르는 영역은 위아래로 6px씩 넓혀 44px (docs/ui-rules.md 2.4). 글자는 이름 · 오른쪽 끝에 맞춘다
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? panelId : undefined}
            // 품목마다 같은 이름이라 어느 품목의 버튼인지 이어 읽는다
            aria-describedby={titleId}
            onClick={() => setOpen((value) => !value)}
            className="relative -mx-2 inline-flex min-h-8 shrink-0 items-center gap-1 justify-self-start rounded-button px-2 text-label font-semibold text-warning after:absolute after:inset-x-0 after:-inset-y-1.5 hover:bg-warning/10"
          >
            {open ? '검토 이유 접기' : '검토 이유 보기'}
            <ChevronDown
              aria-hidden="true"
              className={cn(
                'size-4 transition-transform motion-reduce:transition-none',
                open && 'rotate-180',
              )}
            />
          </button>
        ) : (
          target && (
            <span className="shrink-0 text-caption font-semibold text-warning">
              검토 대상
            </span>
          )
        )}
      </div>
      {dfm?.note && <p className="text-label text-foreground">{dfm.note}</p>}
      {foldable && open && (
        <ul id={panelId} aria-label="검토 이유" className="grid gap-3 pt-1">
          {dfm.issues.map((check, index) => (
            <ReviewIssue key={`${check.ruleCode}-${index}`} check={check} />
          ))}
        </ul>
      )}
    </li>
  );
}

const ISSUE_TONE: Record<DfmCheck['verdict'], string> = {
  FAIL: 'text-danger',
  WARN: 'text-warning',
  PASS: 'text-muted-foreground',
};

/**
 * 펼친 규칙 하나: 이름 옆 판정(배지 바탕 없이 작은 색 글자) · 측정/기준 · 설명. 05 검사 칸과 같은 이름 · 값 · 설명이다.
 * 동의가 필요 없는 경고(ackRequired=false)는 05처럼 흐린 '안내' (S15P31D110-368).
 * 설명이 비어 오면(옛 자료) 그 줄을 뺀다
 */
function ReviewIssue({ check }: Readonly<{ check: DfmCheck }>) {
  const measure = customerMeasureText(check);
  const shown = dfmCheckDisplay(check.verdict, 'customer', check.ackRequired);
  const notice = shown.tone === 'muted';
  return (
    <li className="grid gap-0.5">
      <p className="flex flex-wrap items-baseline gap-x-2 text-label">
        <span className="font-semibold">{dfmRuleName(check.ruleCode)}</span>
        <span
          className={cn(
            'text-caption font-semibold',
            notice ? 'text-muted-foreground' : ISSUE_TONE[check.verdict],
          )}
        >
          {shown.label}
        </span>
      </p>
      {measure && (
        <p className="text-caption text-muted-foreground tabular-nums">
          {measure}
        </p>
      )}
      {check.explanation && (
        <p className="text-caption text-muted-foreground">
          <Sentences text={check.explanation} />
        </p>
      )}
    </li>
  );
}
