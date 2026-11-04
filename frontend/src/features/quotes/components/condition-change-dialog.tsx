'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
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
import type { ItemOptionsPatch, QuoteEstimate } from '../api/quotes-api';
import type { QuoteSheet } from '../api/quote-sheet-api';
import { useCatalog, type CatalogState } from '../hooks/use-catalog';
import {
  useConditionEstimate,
  type ConditionLock,
} from '../hooks/use-condition-estimate';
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
import { EXPIRED_NOTICE, itemTitle, revisionLabel } from '../utils/quote-sheet';
import {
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

type ConditionChangeDialogProps = {
  quote: QuoteSheet;
  /** 05에서 고른 품목. 이 품목 탭으로 연다 */
  initialItemNo: number | undefined;
  /** 화면을 연 채 유효기간이 지났다 (05 useTimePassed) */
  expired: boolean;
  /** 견적서를 다시 불러온다. 그사이 견적 상태가 바뀌었을 때 */
  onReload: () => void;
};

/**
 * 05 '조건 바꾸기' 버튼과 05-2 대화상자 (F1-06 · F2-06). 품목 탭으로 여러 품목의 조건을 바꾸고,
 * 바꿀 때마다 미리보기(estimate)로 금액을 다시 계산한다. 적용하면 다음 차수 견적이 되지만(POST /revisions) BE에 없어 준비 중이다.
 * 와이어프레임 v1.1(고른 품목 하나 · ① 재질 → ② 후공정 단계 · 적용 범위)과 다른 점은 2026-11-03 민석 결정
 * (품목 탭 · 한 번에 적용, 02와 같은 재질 카드 · 수량, 합계는 아래 줄 + 자세히, docs/screens.md 5장 45번)
 */
export function ConditionChangeDialog(props: ConditionChangeDialogProps) {
  const [open, setOpen] = useState(false);
  // 열 때마다 견적서 조건에서 다시 시작한다
  const [session, setSession] = useState(0);
  // 바꾼 품목 수. 있으면 닫기 전에 한 번 묻는다(바꾼 조건은 저장되지 않는다)
  const [changedCount, setChangedCount] = useState(0);
  const [confirmingClose, setConfirmingClose] = useState(false);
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
          if (changedCount > 0) {
            setConfirmingClose(true);
            return;
          }
          setOpen(false);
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
          onChangedCount={setChangedCount}
        />
      </Dialog>
      <CloseConfirm
        open={confirmingClose}
        onOpenChange={setConfirmingClose}
        changedCount={changedCount}
        onConfirm={() => {
          setConfirmingClose(false);
          setChangedCount(0);
          setOpen(false);
        }}
      />
    </>
  );
}

/**
 * 바꾼 조건이 있는데 닫으려 할 때 한 번 묻는다 (02 견적 받기 확인 창과 같은 모양).
 * 열면 첫 버튼(계속 바꾸기)에 포커스가 가서 Enter를 눌러도 바꾼 조건이 남는다
 */
function CloseConfirm({
  open,
  onOpenChange,
  changedCount,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  changedCount: number;
  onConfirm: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader showCloseButton={false}>
          <DialogTitle>닫으면 바꾼 조건이 사라져요</DialogTitle>
          <DialogDescription>
            품목 {changedCount}개를 바꿨어요.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button>계속 바꾸기</Button>
          </DialogClose>
          <Button variant="primary" onClick={onConfirm}>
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
  onChangedCount,
}: ConditionChangeDialogProps & {
  /** 닫힌 뒤에도 닫히는 동안 그려지도록 남아 있다. 닫혀 있으면 미리보기를 부르지 않는다 */
  open: boolean;
  catalogState: CatalogState;
  /** 바꾼 품목 수를 알린다. 더 바꿀 수 없으면(만료 · 상태 바뀜) 버릴 것이 없으니 0 */
  onChangedCount: (count: number) => void;
}) {
  const [draft, setDraft] = useState(() => initialDraft(quote));
  const [selectedNo, setSelectedNo] = useState(initialItemNo);
  // 금액 자세히(본문 맨 아래). 아래 줄은 펼침 버튼만 두고 높이가 그대로다
  const [detailOpen, setDetailOpen] = useState(false);
  const detailId = useId();
  const detailRef = useRef<HTMLDivElement>(null);
  const noteId = useId();
  const itemHeadingId = useId();
  const { catalog, error: catalogError, retry: retryCatalog } = catalogState;
  const estimate = useConditionEstimate(quote, draft, open);
  const changed = changedItemNos(quote, draft);
  const anyChanged = changed.size > 0;
  const locked: ConditionLock | null = expired ? 'expired' : estimate.locked;
  const selected =
    quote.items.find((item) => item.itemNo === selectedNo) ?? quote.items[0];
  const options = selected ? draft.get(selected.itemNo) : undefined;
  // 지금 조건의 판정을 받았고 검토 대상일 때만 (바꾼 직후 · 계산하는 중에는 감춘다)
  const review =
    anyChanged && estimate.current && estimate.estimate?.reviewRequired
      ? estimate.estimate
      : null;
  const reviewItemNos = new Set(review?.reviewItemNos);
  const several = quote.items.length > 1;
  const changedCount = locked ? 0 : changed.size;
  useEffect(() => onChangedCount(changedCount), [changedCount, onChangedCount]);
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

  return (
    <DialogContent
      size="wide"
      // 재질 카드 4열이 이름에 맞는 폭. 화면 폭(max-w-content)까지 늘이면 카드가 비어 보이고 대화상자가 길어진다
      className="max-w-4xl"
    >
      <DialogHeader>
        <DialogTitle>조건 바꾸기</DialogTitle>
        <DialogDescription>바꾸면 금액을 바로 다시 계산해요</DialogDescription>
      </DialogHeader>
      {/* 칸 폭을 본문에 묶는다. 그러지 않으면 옆으로 넘기는 품목 탭 길이만큼 본문이 넓어진다 */}
      <DialogBody className="grid grid-cols-[minmax(0,1fr)] content-start gap-6 pb-4">
        {/* 더 바꿀 수 없으면 안내와 할 일(아래 버튼)만 둔다. 잠긴 칸을 보이면 손대도 되는지 헷갈린다 */}
        {locked ? (
          <LockedNotice locked={locked} />
        ) : (
          selected &&
          options && (
            <>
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
                    onApplyToAll={() =>
                      setDraft((current) =>
                        applyToAll(current, selected.itemNo),
                      )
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
                  <div
                    role="alert"
                    className="flex flex-wrap items-center justify-between gap-3 rounded-card bg-danger-bg p-3"
                  >
                    <p className="text-label text-danger">
                      재질 · 후처리 목록을 불러오지 못했어요.
                    </p>
                    <Button onClick={retryCatalog}>다시 불러오기</Button>
                  </div>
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
              {/* 위 칸과 같은 폭에 둔다. 아래 줄 안에서 펼치면 합계 · 내역 · 버튼의 기준선이 흩어지고 아래 줄이 커진다 */}
              {detailOpen && total?.kind === 'total' && (
                <div ref={detailRef}>
                  <EstimateBreakdown id={detailId} view={total} />
                </div>
              )}
            </>
          )
        )}
      </DialogBody>
      <DialogFooter divider className="items-end">
        {/* 본문을 내려야 보이면 지나치기 쉬워 합계 바로 위에 둔다 (02 아래 바와 같은 자리) */}
        {review && !locked && <ReviewNotice review={review} />}
        {!locked && (
          <EstimateTotal
            view={total}
            onRetry={estimate.retry}
            requestedDueDate={quote.requestedDueDate}
            open={detailOpen}
            onOpenChange={setDetailOpen}
            label={anyChanged ? '바꾼 견적 합계' : '지금 견적 합계'}
            change={totalChange(estimate, quote, anyChanged)}
            dueChange={dueChange(estimate, quote, anyChanged)}
            detailId={detailId}
            align="start"
            className="max-lg:basis-full lg:mr-auto"
          />
        )}
        {/* 누를 수 없는 까닭을 버튼 바로 위에 붙여 함께 읽히게 한다 */}
        <div className="grid gap-1.5 max-md:basis-full md:justify-items-end">
          {!locked && (
            <p id={noteId} className="text-caption text-muted-foreground">
              지금은 바뀐 금액만 볼 수 있어요
            </p>
          )}
          <div className="flex gap-2 max-md:[&>*]:flex-1">
            <DialogClose asChild>
              <Button>{locked ? '닫기' : '취소'}</Button>
            </DialogClose>
            <LockedAction locked={locked} onReload={onReload}>
              {/* 적용하면 다음 차수 견적이 된다(POST /revisions). BE에 없어 누를 수 없다 */}
              <Button variant="primary" disabled aria-describedby={noteId}>
                {revisionLabel(quote.revisionNo + 1)} 받기 · 준비 중
              </Button>
            </LockedAction>
          </div>
        </div>
      </DialogFooter>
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
  onApplyToAll,
  allSame = false,
}: {
  itemChanged: boolean;
  onRevert: () => void;
  /** 품목이 여럿일 때만 */
  onApplyToAll?: () => void;
  /** 모든 품목이 이미 같은 조건이라 적용할 것이 없다 */
  allSame?: boolean;
}) {
  if (!onApplyToAll && !itemChanged) return null;
  return (
    <div className="flex shrink-0 gap-2 max-sm:ml-auto">
      {itemChanged && (
        <Button variant="quiet" onClick={onRevert}>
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
function ReviewNotice({ review }: { review: QuoteEstimate }) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="grid basis-full gap-0.5 rounded-card bg-warning-bg p-3"
    >
      <h3 id={headingId} className="text-label font-semibold text-warning">
        이대로 바꾸면 운영자 확인이 필요해요
      </h3>
      {review.reviewNotice && (
        <p className="text-caption text-foreground">
          <Sentences text={review.reviewNotice} />
        </p>
      )}
    </section>
  );
}

/** 더는 바꿀 수 없을 때 본문 안내 */
function LockedNotice({ locked }: { locked: ConditionLock }) {
  return (
    <p role="alert" className="rounded-card bg-warning-bg p-4 text-body">
      <Sentences
        text={
          locked === 'expired' ? EXPIRED_NOTICE : '견적서를 다시 불러와주세요.'
        }
      />
    </p>
  );
}

/** 더는 바꿀 수 없으면 주 버튼을 할 일로 바꾼다 (만료: 새 견적 받기 · 상태 바뀜: 다시 불러오기) */
function LockedAction({
  locked,
  onReload,
  children,
}: {
  locked: ConditionLock | null;
  onReload: () => void;
  children: ReactNode;
}) {
  if (locked === 'expired') {
    return (
      <Link
        href="/quote/new"
        className={buttonVariants({ variant: 'primary' })}
      >
        새 견적 받기
      </Link>
    );
  }
  if (locked === 'notEditable') {
    return (
      <Button variant="primary" onClick={onReload}>
        견적서 다시 불러오기
      </Button>
    );
  }
  return children;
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
                'inline-flex min-h-11 max-w-64 items-center gap-2 rounded-button border border-input py-1 pl-3.5 text-label transition-colors',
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
