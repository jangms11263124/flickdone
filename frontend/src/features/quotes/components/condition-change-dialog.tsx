'use client';
import { ReviewReasonTags } from './review-reason-tags';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { MiddleTruncate } from '@/components/ui/middle-truncate';
import { Sentences } from '@/components/ui/sentences';
import { cn } from '@/lib/utils';
import type {
  ItemOptionsPatch,
  QuoteEstimate,
  RevisedQuote,
} from '../api/quotes-api';
import type { QuoteSheet } from '../api/quote-sheet-api';
import { useCatalog, type CatalogState } from '../hooks/use-catalog';
import {
  useConditionEstimate,
  type ConditionLock,
} from '../hooks/use-condition-estimate';
import { useReviseQuote } from '../hooks/use-revise-quote';
import {
  allSame,
  applyToAll,
  changedItemNos,
  changeItem,
  dueChange,
  initialDraft,
  itemPriceView,
  revertItem,
  totalChange,
  totalView,
} from '../utils/condition-change';
import { itemTitle } from '../utils/quote-sheet';
import {
  DueDateField,
  FinishField,
  MaterialField,
  PrecisionField,
  QuantityField,
} from './condition-fields';
import {
  EstimateBreakdown,
  EstimateTotal,
  ItemEstimate,
} from './live-estimate';
import { FinalizeConfirm } from './finalize-confirm';
import { RetryAlert } from './retry-alert';

type ConditionChangeDialogProps = {
  quote: QuoteSheet;
  /** 05에서 고른 품목. 이 품목 탭으로 연다 */
  initialItemNo: number | undefined;
  /** 화면을 연 채 유효기간이 지났다 (05 useTimePassed) */
  expired: boolean;
  /** 견적서를 다시 불러온다. 그사이 견적 상태가 바뀌었을 때 */
  onReload: () => void;
  /** 다음 차수 견적을 받았다. 05를 새 차수로(검토로 넘어갔으면 06으로) 다시 그린다 */
  onRevised: (quote: RevisedQuote) => void;
  /** 서버가 유효기간이 지났다고 했다(410). 닫으면 05도 만료로 바꾼다 */
  onExpired: () => void;
};

/**
 * 05 '조건 바꾸기' 버튼과 05-2 대화상자 (F1-06 · F2-06). 품목 탭으로 여러 품목의 조건을 바꾸고,
 * 바꿀 때마다 미리보기(estimate)로 금액을 다시 계산한다. '다음 차수 견적 받기'로 바꾼 조건을 저장해 새 차수 견적을 받는다(POST /revisions).
 * 와이어프레임 v1.1(고른 품목 하나 · ① 재질 → ② 후공정 단계 · 적용 범위)과 다른 점은 2026-11-03 민석 결정
 * (품목 탭 · 한 번에 적용, 02와 같은 재질 카드 · 수량, 합계는 아래 줄 + 자세히, docs/screens.md 5장 45번)
 */
export function ConditionChangeDialog({
  onRevised,
  onExpired,
  ...props
}: ConditionChangeDialogProps) {
  const [open, setOpen] = useState(false);
  // 열 때마다 견적서 조건에서 다시 시작한다
  const [session, setSession] = useState(0);
  // 바꾼 품목 수 · 희망 수령일. 있으면 닫기 전에 한 번 묻는다(받기 전에는 바꾼 조건이 저장되지 않는다)
  const [changes, setChanges] = useState<ConditionChanges>(NO_CHANGES);
  const reportChanges = useCallback(
    (items: number, due: boolean) =>
      setChanges((current) =>
        current.items === items && current.due === due
          ? current
          : { items, due },
      ),
    [],
  );
  const changed = changes.items > 0 || changes.due;
  const [confirmingClose, setConfirmingClose] = useState(false);
  // 다음 차수 견적을 받는 중. 그사이에는 닫지 않는다(받은 결과로 05를 다시 그린다)
  const [sending, setSending] = useState(false);
  // 더는 바꿀 수 없는 까닭. 닫으면 05도 그 상태로 맞춘다(만료 · 다시 불러오기)
  const [lock, setLock] = useState<ConditionLock | null>(null);
  // 재질 · 후처리 목록은 05와 함께 한 번만 불러 둔다. 열 때 칸이 이미 있어야 첫 입력(고른 재질)으로 포커스가 간다
  const catalog = useCatalog();
  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (next) {
            setSession((count) => count + 1);
            setOpen(true);
            return;
          }
          // 취소 · X · 바깥 누름 · Esc 모두 여기로 온다
          if (sending) return;
          if (changed) {
            setConfirmingClose(true);
            return;
          }
          setOpen(false);
          // 닫은 뒤에도 05가 주문할 수 있는 견적처럼 남지 않게 한다
          if (lock === 'expired') onExpired();
          if (lock === 'notEditable') props.onReload();
        }}
      >
        {/* 유효기간이 지나면 버튼은 감춘다. 열려 있던 대화상자는 만료 안내로 바뀐다 */}
        {!props.expired && (
          <DialogTrigger asChild>
            <Button>조건 바꾸기</Button>
          </DialogTrigger>
        )}
        <ConditionChangeContent
          key={session}
          {...props}
          open={open}
          catalogState={catalog}
          onChanges={reportChanges}
          onSendingChange={setSending}
          onLockChange={setLock}
          onRevised={(quote) => {
            setChanges(NO_CHANGES);
            setOpen(false);
            onRevised(quote);
          }}
        />
      </Dialog>
      <CloseConfirm
        open={confirmingClose}
        onOpenChange={setConfirmingClose}
        changes={changes}
        onConfirm={() => {
          setConfirmingClose(false);
          setChanges(NO_CHANGES);
          setOpen(false);
        }}
      />
    </>
  );
}

/** 대화상자에서 바꾼 것: 품목 수와 희망 수령일 */
type ConditionChanges = { items: number; due: boolean };
const NO_CHANGES: ConditionChanges = { items: 0, due: false };

function changesText({ items, due }: ConditionChanges) {
  if (items > 0 && due) return `품목 ${items}개와 희망 수령일을 바꿨어요.`;
  if (due) return '희망 수령일을 바꿨어요.';
  return `품목 ${items}개를 바꿨어요.`;
}

/**
 * 바꾼 조건이 있는데 닫으려 할 때 한 번 묻는다 (02 견적 받기 확인 창과 같은 모양).
 * 열면 첫 버튼(계속 바꾸기)에 포커스가 가서 Enter를 눌러도 바꾼 조건이 남는다.
 * 닫으면 바꾼 조건을 되돌릴 수 없어 '닫기'는 빨간 글자다 (docs/ui-rules.md 2.11)
 */
function CloseConfirm({
  open,
  onOpenChange,
  changes,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  changes: ConditionChanges;
  onConfirm: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="confirm">
        <DialogHeader showCloseButton={false}>
          <DialogTitle>닫으면 바꾼 조건이 사라져요</DialogTitle>
          <DialogDescription>{changesText(changes)}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="quiet">계속 바꾸기</Button>
          </DialogClose>
          <Button variant="quiet-danger" onClick={onConfirm}>
            닫기
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ConditionChangeContent({
  quote,
  initialItemNo,
  expired,
  onReload,
  open,
  catalogState,
  onChanges,
  onSendingChange,
  onLockChange,
  onRevised,
}: Omit<ConditionChangeDialogProps, 'onExpired'> & {
  /** 닫힌 뒤에도 닫히는 동안 그려지도록 남아 있다. 닫혀 있으면 미리보기를 부르지 않는다 */
  open: boolean;
  catalogState: CatalogState;
  /** 바꾼 품목 수와 희망 수령일을 바꿨는지 알린다. 더 바꿀 수 없으면(만료 · 상태 바뀜) 버릴 것이 없으니 0 · false */
  onChanges: (items: number, due: boolean) => void;
  /** 다음 차수 견적을 받는 중인지 알린다 */
  onSendingChange: (sending: boolean) => void;
  /** 더는 바꿀 수 없게 됐는지 알린다 */
  onLockChange: (lock: ConditionLock | null) => void;
}) {
  const [draft, setDraft] = useState(() => initialDraft(quote));
  // 희망 수령일은 견적 하나에 하나라 품목 조건(draft)과 따로 둔다
  const [dueDate, setDueDate] = useState(quote.requestedDueDate);
  const [selectedNo, setSelectedNo] = useState(initialItemNo);
  // 금액 자세히(본문 맨 아래). 아래 줄은 펼침 버튼만 두고 높이가 그대로다
  const [detailOpen, setDetailOpen] = useState(false);
  const detailId = useId();
  const detailRef = useRef<HTMLDivElement>(null);
  const noteId = useId();
  const itemHeadingId = useId();
  const { catalog, error: catalogError, retry: retryCatalog } = catalogState;
  const estimate = useConditionEstimate(quote, draft, open, dueDate);
  const changed = changedItemNos(quote, draft);
  const dueChanged = dueDate !== quote.requestedDueDate;
  const anyChanged = changed.size > 0 || dueChanged;
  // 지금 조건의 판정을 받았고 검토 대상일 때만 (바꾼 직후 · 계산하는 중에는 감춘다)
  const review =
    anyChanged && estimate.current && estimate.estimate?.reviewRequired
      ? estimate.estimate
      : null;
  const revise = useReviseQuote({
    quote,
    draft,
    dueDate,
    reviewKnown: review !== null,
    onRevised,
    onFailedItem: setSelectedNo,
  });
  const locked: ConditionLock | null = expired
    ? 'expired'
    : (revise.locked ?? estimate.locked);
  const selected =
    quote.items.find((item) => item.itemNo === selectedNo) ?? quote.items[0];
  const options = selected ? draft.get(selected.itemNo) : undefined;
  const reviewItemNos = new Set(review?.reviewItemNos);
  const several = quote.items.length > 1;
  const changedCount = locked ? 0 : changed.size;
  const dueToDiscard = !locked && dueChanged;
  useEffect(
    () => onChanges(changedCount, dueToDiscard),
    [changedCount, dueToDiscard, onChanges],
  );
  useEffect(
    () => onSendingChange(revise.sending),
    [revise.sending, onSendingChange],
  );
  useEffect(() => onLockChange(locked), [locked, onLockChange]);
  // 받을 수 없는 까닭. 버튼 바로 위에 두고 버튼이 읽어 준다
  const blockedReason = revise.incomplete
    ? '모든 품목의 재질과 수량을 골라주세요'
    : anyChanged
      ? null
      : '조건을 바꾸면 받을 수 있어요';
  const total = totalView(estimate, quote, anyChanged);
  // 펼치면 본문 맨 아래 내역이 보이게 내린다
  useEffect(() => {
    if (detailOpen) detailRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [detailOpen]);
  const revertSelected = () => {
    if (!selected) return;
    setDraft((current) => revertItem(current, quote, selected.itemNo));
  };
  // 재질을 바꾸면 그 재질에서 못 쓰는 후처리 · 적층 두께를 뺀다 (재질 목록을 불러온 뒤에만 칸이 보인다)
  const change = (itemNo: number, patch: ItemOptionsPatch) => {
    if (!catalog) return;
    setDraft((current) =>
      changeItem(current, itemNo, patch, catalog.materials),
    );
  };

  // 더 바꿀 수 없으면 칸을 모두 거두고 작은 확인 창 모양으로 바꾼다. 넓은 창에 안내 한 줄만 남으면 비어 보인다
  if (locked) return <LockedContent locked={locked} onReload={onReload} />;

  return (
    <DialogContent
      size="wide"
      // 재질 카드 4열이 이름에 맞는 폭. 화면 폭(max-w-content)까지 늘이면 카드가 비어 보이고 대화상자가 길어진다
      className="max-w-4xl"
    >
      {/* 아래 '취소'가 같은 일을 하므로 오른쪽 위 X는 두지 않는다 (Esc · 바깥 눌러 닫기는 그대로) */}
      <DialogHeader showCloseButton={false}>
        <DialogTitle>조건 바꾸기</DialogTitle>
        <DialogDescription>바꾸면 금액을 바로 다시 계산해요</DialogDescription>
      </DialogHeader>
      {/* 칸 폭을 본문에 묶는다. 그러지 않으면 옆으로 넘기는 품목 탭 길이만큼 본문이 넓어진다 */}
      <DialogBody className="grid grid-cols-[minmax(0,1fr)] content-start gap-6 pb-4">
        {selected && options && (
          // 받는 동안에는 칸을 잠근다. 보낸 조건과 화면의 조건이 달라지지 않게
          <fieldset disabled={revise.sending} className="contents">
            {several && (
              // 탭은 한 줄로 두고 넘쳐도 옆으로 넘긴다. 좁은 화면은 적용 버튼이 아래 줄 오른쪽으로 간다
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <ItemTabs
                  quote={quote}
                  selectedNo={selected.itemNo}
                  onSelect={setSelectedNo}
                  changed={changed}
                  reviewItemNos={reviewItemNos}
                  className="min-w-0 flex-1 max-sm:basis-full"
                />
                <ItemActions
                  itemChanged={changed.has(selected.itemNo)}
                  onRevert={revertSelected}
                  fallbackId={itemHeadingId}
                  onApplyToAll={() =>
                    setDraft((current) => applyToAll(current, selected.itemNo))
                  }
                  allSame={allSame(draft)}
                />
              </div>
            )}
            <section aria-labelledby={itemHeadingId} className="grid gap-6">
              {/* 탭이 있으면 고른 탭이 이름을 보이니 제목은 화면 읽기 프로그램에만 둔다 */}
              <div
                className={cn(
                  'flex flex-wrap items-center justify-between gap-3',
                  several && 'contents',
                )}
              >
                <h3
                  id={itemHeadingId}
                  // '이 품목 되돌리기'가 사라질 때 포커스를 받는 자리
                  tabIndex={-1}
                  className={cn(
                    'min-w-0 font-mono text-label font-semibold',
                    several && 'sr-only',
                  )}
                >
                  <MiddleTruncate text={itemTitle(selected)} />
                </h3>
                {!several && (
                  <ItemActions
                    itemChanged={changed.has(selected.itemNo)}
                    onRevert={revertSelected}
                    fallbackId={itemHeadingId}
                  />
                )}
              </div>
              {catalog && (
                <>
                  <MaterialField
                    materials={catalog.materials}
                    options={options}
                    onChange={(patch) => change(selected.itemNo, patch)}
                    cardsClassName="grid-cols-2 sm:grid-cols-3 md:grid-cols-4"
                    withPrecision={false}
                  />
                  {/* 수량 칸 옆이 비지 않게 고정밀 출력을 같은 줄에 둔다 */}
                  <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
                    <QuantityField
                      key={selected.itemNo}
                      value={options.quantity}
                      onCommit={(quantity) =>
                        change(selected.itemNo, { quantity })
                      }
                      disabled={false}
                    />
                    <PrecisionField
                      materials={catalog.materials}
                      options={options}
                      onChange={(patch) => change(selected.itemNo, patch)}
                      describe={false}
                    />
                  </div>
                  <FinishField
                    materials={catalog.materials}
                    finishes={catalog.finishes}
                    options={options}
                    onChange={(patch) => change(selected.itemNo, patch)}
                  />
                </>
              )}
              {catalogError ? (
                <RetryAlert
                  message="재질 · 후처리 목록을 불러오지 못했어요."
                  actionLabel="다시 불러오기"
                  onRetry={retryCatalog}
                />
              ) : (
                !catalog && (
                  <p className="text-label text-muted-foreground">
                    조건을 불러오는 중이에요
                  </p>
                )
              )}
              {/* 아래 줄의 구분선과 겹치지 않게 위 선 없이 둔다 */}
              <ItemEstimate
                label="이 품목 금액"
                view={itemPriceView(
                  estimate,
                  quote,
                  selected.itemNo,
                  anyChanged,
                )}
                className="border-t-0 pt-0"
              />
            </section>
            {/* 희망 수령일은 견적 하나에 하나라 품목 칸(탭) 밖, 아래 줄 예상 납기 바로 위에 둔다.
                선으로 품목 칸과 나눠 탭을 바꿔도 그대로인 값임을 보인다 */}
            <div className="border-t border-border pt-6 sm:max-w-xs">
              <DueDateField
                value={dueDate}
                onCommit={setDueDate}
                disabled={revise.sending}
              />
            </div>
            {/* 위 칸과 같은 폭에 둔다. 아래 줄 안에서 펼치면 합계 · 내역 · 버튼의 기준선이 흩어지고 아래 줄이 커진다 */}
            {detailOpen && total?.kind === 'total' && (
              <div ref={detailRef}>
                <EstimateBreakdown id={detailId} view={total} />
              </div>
            )}
          </fieldset>
        )}
      </DialogBody>
      <DialogFooter divider className="items-end">
        {/* 본문을 내려야 보이면 지나치기 쉬워 합계 바로 위에 둔다 (02 아래 바와 같은 자리) */}
        {review && <ReviewNotice review={review} requestedDueDate={dueDate} />}
        {/* 안내는 계산이 끝난 뒤 새로 생겨, 처음부터 있는 영역에서 읽어 준다 (docs/ui-rules.md 10.4) */}
        <p role="status" className="sr-only">
          {review ? '이대로 바꾸면 운영자 확인이 필요해요' : ''}
        </p>
        <EstimateTotal
          view={total}
          onRetry={estimate.retry}
          requestedDueDate={dueDate}
          open={detailOpen}
          onOpenChange={setDetailOpen}
          label={anyChanged ? '바꾼 견적 합계' : '지금 견적 합계'}
          change={totalChange(estimate, quote, anyChanged)}
          dueChange={dueChange(estimate, quote, anyChanged)}
          detailId={detailId}
          align="start"
          className="max-lg:basis-full lg:mr-auto"
        />
        {/* 누를 수 없는 까닭 · 받지 못한 까닭을 버튼 바로 위에 붙여 함께 읽히게 한다 (02 견적 받기 실패와 같은 빨간 문구) */}
        <div className="grid gap-1.5 max-md:basis-full md:justify-items-end">
          {revise.failure ? (
            <p role="alert" className="text-label text-danger md:text-right">
              <Sentences text={revise.failure} />
            </p>
          ) : (
            blockedReason && (
              <p id={noteId} className="text-caption text-muted-foreground">
                {blockedReason}
              </p>
            )
          )}
          <div className="flex gap-2 max-md:[&>*]:flex-1">
            <DialogClose asChild>
              <Button disabled={revise.sending}>취소</Button>
            </DialogClose>
            <Button
              variant="primary"
              onClick={revise.request}
              disabled={blockedReason !== null || revise.stuck}
              aria-describedby={blockedReason ? noteId : undefined}
              loading={revise.sending}
              loadingText="받는 중"
            >
              {/* 차수(2번째 견적)는 받은 뒤 견적서 제목줄이 알린다. 버튼은 할 일만 */}
              새 견적 받기
            </Button>
          </div>
        </div>
      </DialogFooter>
      {/* 운영자 확인으로 넘어가는 변경이면 받기 전에 한 번 더 묻는다 (02 견적 받기와 같은 창) */}
      <FinalizeConfirm
        open={revise.confirmOpen}
        onOpenChange={revise.setConfirmOpen}
        onConfirm={revise.confirm}
      />
    </DialogContent>
  );
}

/**
 * 고른 품목의 조건을 다루는 버튼. '이 품목 되돌리기'는 그 품목을 바꿨을 때만 보인다(모두 되돌리려면 닫고 다시 연다).
 * '모든 품목에 적용'은 품목이 여럿일 때만
 */
function ItemActions({
  itemChanged,
  onRevert,
  fallbackId,
  onApplyToAll,
  allSame = false,
}: {
  itemChanged: boolean;
  onRevert: () => void;
  /** 되돌리면 버튼이 사라져, 옆에 누를 버튼이 없을 때 포커스를 옮길 곳(품목 제목) */
  fallbackId: string;
  /** 품목이 여럿일 때만 */
  onApplyToAll?: () => void;
  /** 모든 품목이 이미 같은 조건이라 적용할 것이 없다 */
  allSame?: boolean;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  // 누른 버튼이 사라지므로 옆 '모든 품목에 적용'이나 품목 제목으로 포커스를 옮긴다 (docs/ui-rules.md 10.2)
  const revert = () => {
    flushSync(onRevert);
    const next = rootRef.current?.querySelector<HTMLButtonElement>(
      'button:not(:disabled)',
    );
    (next ?? document.getElementById(fallbackId))?.focus();
  };
  if (!onApplyToAll && !itemChanged) return null;
  return (
    <div ref={rootRef} className="flex shrink-0 gap-2 max-sm:ml-auto">
      {itemChanged && (
        <Button variant="quiet" onClick={revert}>
          이 품목 되돌리기
        </Button>
      )}
      {onApplyToAll && (
        <Button onClick={onApplyToAll} disabled={allSame}>
          모든 품목에 적용
        </Button>
      )}
    </div>
  );
}

/** 이대로 바꾸면 운영자 확인으로 넘어간다 (서버 안내 문구 그대로) */
function ReviewNotice({
  review,
  requestedDueDate,
}: {
  review: QuoteEstimate;
  requestedDueDate: string | null;
}) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="grid basis-full gap-0.5 rounded-card bg-warning-bg p-3"
    >
      <h3 id={headingId} className="text-label font-semibold text-warning">
        이대로 바꾸면 운영자 확인이 필요해요
      </h3>
      <ReviewReasonTags
        dueDateReview={
          !!review.summary.expectedDueDate &&
          !!requestedDueDate &&
          review.summary.expectedDueDate > requestedDueDate
        }
        itemReview={review.reviewItemNos.length > 0}
      />
      {review.reviewNotice && (
        <p className="text-caption text-foreground">
          <Sentences text={review.reviewNotice} />
        </p>
      )}
    </section>
  );
}

const LOCKED = {
  expired: {
    title: '주문 기한이 지났어요',
    description: '바꾼 조건은 저장되지 않았어요. 새 견적을 받아주세요.',
  },
  notEditable: {
    title: '견적 상태가 바뀌었어요',
    description: '바꾼 조건은 저장되지 않았어요. 견적서를 다시 불러와주세요.',
  },
};

/**
 * 더는 바꿀 수 없을 때(만료 410 · 상태 바뀜 409): 02 확인 창과 같은 작은 창으로 무엇이 됐는지와 할 일만 둔다.
 * 닫기 · 할 일 두 버튼이 있어 X는 두지 않는다. 할 일은 만료면 새 견적 받기, 상태가 바뀌었으면 견적서 다시 불러오기
 */
function LockedContent({
  locked,
  onReload,
}: {
  locked: ConditionLock;
  onReload: () => void;
}) {
  const text = LOCKED[locked];
  return (
    <DialogContent size="confirm" role="alertdialog">
      <DialogHeader showCloseButton={false}>
        <DialogTitle>{text.title}</DialogTitle>
        <DialogDescription>
          <Sentences text={text.description} />
        </DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="quiet">닫기</Button>
        </DialogClose>
        {locked === 'expired' ? (
          <Link
            href="/quote/new"
            className={buttonVariants({ variant: 'quiet-primary' })}
          >
            새 견적 받기
          </Link>
        ) : (
          <Button variant="quiet-primary" onClick={onReload}>
            견적서 다시 불러오기
          </Button>
        )}
      </DialogFooter>
    </DialogContent>
  );
}

/**
 * 품목 탭 (02 파일 탭과 같은 모양). 바꾼 품목은 '바뀜', 이대로 바꾸면 검토 대상인 품목은 '검토 대상'.
 * 검토 대상은 배지만 경고색으로 둔다. 탭 바탕까지 칠하면 고른 탭보다 눈에 먼저 들어온다.
 * 한 줄로 두고 넘치면 옆으로 넘기며, 고른 탭이 보이게 옮긴다
 */
function ItemTabs({
  quote,
  selectedNo,
  onSelect,
  changed,
  reviewItemNos,
  className,
}: {
  quote: QuoteSheet;
  selectedNo: number;
  onSelect: (itemNo: number) => void;
  changed: ReadonlySet<number>;
  reviewItemNos: ReadonlySet<number>;
  className?: string;
}) {
  const selectedRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    selectedRef.current?.scrollIntoView?.({
      block: 'nearest',
      inline: 'nearest',
    });
  }, [selectedNo]);
  return (
    <ul
      aria-label="품목"
      className={cn('flex gap-1.5 overflow-x-auto pb-1', className)}
    >
      {quote.items.map((item) => {
        const selected = item.itemNo === selectedNo;
        const label = reviewItemNos.has(item.itemNo)
          ? ({ text: '검토 대상', tone: 'warning' } as const)
          : changed.has(item.itemNo)
            ? ({ text: '바뀜', tone: 'info' } as const)
            : null;
        return (
          <li key={item.itemNo} className="shrink-0">
            <button
              ref={selected ? selectedRef : undefined}
              type="button"
              aria-current={selected || undefined}
              onClick={() => onSelect(item.itemNo)}
              className={cn(
                // 넘침을 숨긴 줄이라 포커스 선을 안쪽에 긋는다 (docs/ui-rules.md 10.1)
                'inline-flex min-h-11 max-w-64 items-center gap-2 rounded-button border border-input py-1 pl-3.5 text-label transition-colors focus-visible:-outline-offset-2',
                'hover:bg-secondary',
                label ? 'pr-2' : 'pr-3.5',
                selected && 'border-primary bg-info-bg font-semibold',
              )}
            >
              <MiddleTruncate text={itemTitle(item)} className="font-mono" />
              {label && (
                <Badge tone={label.tone} icon={null}>
                  {label.text}
                </Badge>
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
