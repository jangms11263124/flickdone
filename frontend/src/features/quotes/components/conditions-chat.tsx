'use client';

import { useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { CircleAlert, LoaderCircle } from 'lucide-react';
import { ChatLog } from '@/components/chat/chat-log';
import { ChatBubble, ChatCard, ChatNote } from '@/components/chat/chat-message';
import { ChoiceChips } from '@/components/chat/choice-chips';
import { ExampleChips } from '@/components/chat/example-chips';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { MiddleTruncate } from '@/components/ui/middle-truncate';
import { Sentences } from '@/components/ui/sentences';
import { formatMoney } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { Finish, Material } from '../api/catalog-api';
import type {
  DraftQuote,
  DraftQuoteItem,
  ItemOptionsPatch,
} from '../api/quotes-api';
import type { ConditionsChat as ChatState } from '../hooks/use-conditions-chat';
import {
  choicePriceBasis,
  choicePriceContext,
  choicePriceKey,
  PRICE_WAITING_TEXT,
  useChoicePrices,
  type ChoicePriceCall,
  type ItemPriceState,
} from '../hooks/use-choice-prices';
import type { QuoteInterpret } from '../hooks/use-quote-interpret';
import {
  ASKS_TITLE,
  FILLED_TITLE,
  NOT_FOUND_TITLE,
  SAME_TITLE,
  SUGGESTION_TITLE,
  filledRows,
  itemConditionsLine,
  nothingToFill,
  suggestionRow,
  type FilledRow,
  type PastReply,
} from '../utils/chat-reply';
import {
  DUE_KEY,
  appliedChange,
  applyPlan,
  editedKeys,
  needsTextAnswer,
  type AppliedChange,
  type Ask,
  type AskChoice,
  type InterpretNotice,
  type Suggestion,
} from '../utils/interpret';
import {
  MAX_QUANTITY,
  MIN_QUANTITY,
  QUANTITY_RANGE_ERROR,
  parseQuantity,
} from '../utils/item-options';
import {
  SPEC_EXAMPLE,
  specEvidence,
  type AttachedSpec,
  type SpecEvidence,
} from '../utils/spec-file';
import { CONDITION_EXAMPLES } from './assistant-panel';
import { RetryAlert } from './retry-alert';

type Catalog = { materials: Material[]; finishes: Finish[] };

type ConditionsChatProps = {
  chat: ChatState;
  ai: QuoteInterpret;
  quote: DraftQuote;
  catalog: Catalog | null;
  /** 품목이 금액을 낼 수 있는지 (재질 선택지 금액을 부를지) */
  priceState: (itemNo: number) => ItemPriceState;
  /** 보낸 글을 바로 보내지 못하고 기다리는 까닭 (예: "파일 분석이 끝나면 이 글로 조건을 채워드려요") */
  waitText?: string;
  /** 붙였지만 AI에게 아직 보내지 않은 사양서. 있으면 읽히는 법을 보인다 (docs/screens.md 5장 64번) */
  spec?: AttachedSpec | null;
  /** 품목 옵션 저장 (되돌리기 · 다시 채우기 · 되물음 선택지) */
  onUpdateItem: (itemNo: number, patch: ItemOptionsPatch) => void;
  onDueDateChange: (date: string | null) => void;
  /** 파일 이름을 누르면 그 파일을 고른다 */
  onSelectItem: (itemNo: number) => void;
  /** 예시 칩: 보내지 않고 입력창을 채운다 */
  onPickExample: (text: string) => void;
  disabled?: boolean;
};

/**
 * 02 제작 조건 화면의 'AI 대화' 탭 (와이어프레임 v1.1 QuoteNew, docs/screens.md 5장 46 · 47번).
 * 위에서부터: 첫 화면에서 쓴 글(원문), 새로고침 뒤면 지금 조건, 이 화면에서 오간 글과 지난 답, 지금 답.
 * 지금 답만 누를 수 있다: AI가 채운 조건(되돌리기), 되돌린 제안(다시 채우기), 되물음 선택지(금액과 함께).
 * 탭만 넘기는 버튼('제작 조건에서 모두 보기')은 두지 않는다(바로 위 탭과 같은 일, docs/ui-rules.md 2.6).
 * 직접 답할 물음은 탭 아래 입력창으로 답한다
 */
export function ConditionsChat({
  chat,
  ai,
  quote,
  catalog,
  priceState,
  waitText,
  spec = null,
  onUpdateItem,
  onDueDateChange,
  onSelectItem,
  onPickExample,
  disabled = false,
}: Readonly<ConditionsChatProps>) {
  const opening = quote.requestText?.trim() || null;
  const quiet =
    opening === null && !chat.restoredAtStart && chat.entries.length === 0;
  const named = quote.items.length > 1;
  // 붙인 사양서를 읽히는 법: 보낼 글을 기다리거나 읽는 중이 아닐 때 대화 맨 아래에
  const specShown = spec !== null && !ai.interpreting && chat.pending === null;
  // 사양서 예시 칩은 다시 보낼 수 있을 때만 (회차를 다 썼으면 운영자가 사양서를 확인한다)
  const specChip = specShown && !ai.limitReached;
  let examples: string[] | null = null;
  if (chat.pending === null) {
    if (specChip)
      examples = quiet ? [SPEC_EXAMPLE, ...CONDITION_EXAMPLES] : [SPEC_EXAMPLE];
    else if (quiet) examples = CONDITION_EXAMPLES;
  }

  let current = null;
  if (ai.interpreting) {
    // 처음 읽는 사양서는 글로 옮기느라 오래 걸린다(최대 2분, docs/api.md 5장 interpret 사양서 읽기)
    current = <ReadingCard withSpec={spec !== null} />;
  } else if (chat.pending !== null) {
    // 올리기 · 분석을 기다리면 그 까닭을, 저장 · 목록 불러오기처럼 곧 끝나면 보내는 중으로 보인다
    current = (
      <ChatCard tone="quiet">
        <p className="text-muted-foreground">
          {waitText ?? '글을 보내는 중이에요'}
        </p>
      </ChatCard>
    );
  } else {
    current = (
      <>
        {(ai.error || chat.failed) && (
          <SendError
            // 오류 없이 못 보냈으면 다른 창에서 보낸 해석을 먼저 읽은 것이다 (409 INTERPRET_IN_PROGRESS)
            message={
              ai.error ??
              '다른 창에서 보낸 글을 먼저 읽었어요. 이 글도 읽으려면 다시 보내주세요.'
            }
            onResend={chat.failed ? chat.resend : undefined}
            disabled={disabled}
          />
        )}
        <CurrentReply
          chat={chat}
          ai={ai}
          quote={quote}
          catalog={catalog}
          priceState={priceState}
          named={named}
          onUpdateItem={onUpdateItem}
          onDueDateChange={onDueDateChange}
          onSelectItem={onSelectItem}
          disabled={disabled}
        />
      </>
    );
  }

  return (
    <>
      <ChatLog
        label="AI 대화"
        intro={
          <>
            {quiet && !specShown && (
              <ChatCard title="원하는 조건을 적어주세요">
                <p className="text-foreground">
                  적어주시면 AI가 ‘제작 조건’ 탭을 채워드려요.
                </p>
              </ChatCard>
            )}
            {opening && <ChatBubble>{opening}</ChatBubble>}
            {chat.restoredAtStart && (
              <CurrentConditions
                quote={quote}
                catalog={catalog}
                named={named}
                onSelectItem={onSelectItem}
              />
            )}
          </>
        }
        // 새 글 · 새 답이 붙거나 읽기 시작 · 끝날 때 맨 아래로 내린다
        scrollKey={`${chat.entries.length}:${chat.pending !== null}:${ai.interpreting}:${chat.result?.round ?? ''}:${ai.error ?? ''}:${specShown ? spec.fileId : ''}`}
        className="flex-1 px-4"
      >
        {chat.entries.map((entry) =>
          entry.kind === 'customer' ? (
            <ChatBubble key={entry.key}>{entry.text}</ChatBubble>
          ) : (
            <PastReplyCard key={entry.key} reply={entry.reply} />
          ),
        )}
        {current}
        {specShown && <SpecCard spec={spec} canSend={!ai.limitReached} />}
      </ChatLog>
      {examples && (
        <ExampleChips
          label="눌러서 채우기"
          examples={examples}
          onPick={onPickExample}
          disabled={disabled}
          className="px-4"
        />
      )}
    </>
  );
}

/**
 * 해석하지 못함. 다시 보낼 수 있으면 빨간 상자 없이 빨간 문구와 옆 '다시 보내기'(옅은 파랑 작은 버튼),
 * 알리기만 하면 빨간 상자 (docs/ui-rules.md 2.3)
 */
function SendError({
  message,
  onResend,
  disabled,
}: Readonly<{ message: string; onResend?: () => void; disabled: boolean }>) {
  if (!onResend) {
    return (
      <p className="rounded-card bg-danger-bg p-3 text-label text-danger">
        <Sentences text={message} />
      </p>
    );
  }
  return (
    <RetryAlert
      message={message}
      actionLabel="다시 보내기"
      onRetry={onResend}
      disabled={disabled}
      // 대화 목록(role=log)이 새 줄을 읽어 주므로 따로 알리지 않는다
      announce={false}
    />
  );
}

/** AI가 글을 읽는 동안. 조건 · 파일은 잠긴다 (docs/screens.md 5장 22번) */
function ReadingCard({ withSpec = false }: Readonly<{ withSpec?: boolean }>) {
  return (
    <ChatCard tone="quiet">
      <p className="flex items-start gap-2 text-muted-foreground">
        <LoaderCircle
          className="mt-0.5 size-4 shrink-0 animate-spin"
          aria-hidden="true"
        />
        <Sentences
          text={
            withSpec
              ? 'AI가 요청 글과 사양서를 읽고 있어요. 사양서는 2분까지 걸릴 수 있어요.'
              : 'AI가 요청 글을 읽고 있어요. 다 읽으면 조건을 고칠 수 있어요.'
          }
        />
      </p>
    </ChatCard>
  );
}

/**
 * 붙였지만 AI에게 아직 보내지 않은 사양서 (docs/screens.md 5장 64번, 2026-11-05 민석 안 B).
 * 서버는 글 없이 해석하지 않아, 글을 보내면 사양서도 함께 읽는다고 알리고 예시 칩으로 글을 채우게 한다.
 * 입력창과 같은 일을 하는 버튼은 두지 않는다 (docs/ui-rules.md 2.6).
 * 보내지 않고 견적을 받으면 운영자가 사양서를 확인한다 (docs/api.md 5장 finalize)
 */
function SpecCard({
  spec,
  canSend,
}: Readonly<{ spec: AttachedSpec; canSend: boolean }>) {
  return (
    <ChatCard title="사양서를 붙였어요">
      <p className="min-w-0 font-mono text-muted-foreground">
        <MiddleTruncate text={spec.name} />
      </p>
      <p className="text-foreground">
        {canSend
          ? '글을 보내면 사양서도 함께 읽고 조건을 채워드려요.'
          : '조건은 ‘제작 조건’ 탭에서 골라주세요.'}
      </p>
      <ChatNote>
        {canSend
          ? '보내지 않고 견적을 받으면 운영자가 사양서를 확인해요.'
          : '견적을 받으면 운영자가 사양서를 확인해요.'}
      </ChatNote>
    </ChatCard>
  );
}

/**
 * 사양서에서 찾은 근거 묶음 (F1-04 추출 근거, docs/screens.md 5장 65번, 2026-11-05 민석 안 B).
 * 칸 · 값 아래 옅은 바탕 상자에 칸 이름 · 쪽 번호 · 사양서 글을 모은다. 고객 글에서 찾은 근거는 보이지 않는다
 */
function EvidenceGroup({
  rows,
  evidence,
  quote,
  named,
}: Readonly<{
  rows: FilledRow[];
  evidence: ReadonlyMap<string, SpecEvidence>;
  quote: DraftQuote;
  /** 파일이 여럿이면 파일 이름 아래에 그 파일의 근거를 모은다 */
  named: boolean;
}>) {
  const found = rows.flatMap((row) => {
    const item = evidence.get(row.key);
    return item ? [{ row, item }] : [];
  });
  if (found.length === 0) return null;
  return (
    <div className="grid gap-1.5 rounded-field bg-card px-3 py-2.5 text-caption text-muted-foreground">
      <p className="font-semibold">사양서에서 찾았어요</p>
      <ul className="grid gap-1">
        {found.map(({ row, item }, index) => {
          const file =
            named &&
            row.itemNo !== null &&
            found[index - 1]?.row.itemNo !== row.itemNo
              ? quote.items.find((i) => i.itemNo === row.itemNo)
              : undefined;
          return (
            <li key={row.key} className="grid gap-1">
              {file && (
                <span className="min-w-0 font-mono">
                  <MiddleTruncate text={file.file.name} />
                </span>
              )}
              <span className="flex items-baseline gap-2">
                <span className="w-20 shrink-0">
                  {row.label} · {item.page}쪽
                </span>
                <span className="min-w-0 break-words">“{item.quote}”</span>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** 새로고침 뒤 대화 맨 위: 파일마다 지금 조건 한 줄 (docs/screens.md 5장 46번) */
function CurrentConditions({
  quote,
  catalog,
  named,
  onSelectItem,
}: Readonly<{
  quote: DraftQuote;
  catalog: Catalog | null;
  named: boolean;
  onSelectItem: (itemNo: number) => void;
}>) {
  return (
    <ChatCard title="지금 조건이에요">
      <ul className="grid gap-1.5">
        {quote.items.map((item) => (
          <li key={item.itemNo} className="grid gap-0.5">
            {named && (
              <FileName item={item} onSelect={onSelectItem} truncateMiddle />
            )}
            <span className="text-foreground">
              {itemConditionsLine(item, catalog, quote.requestedDueDate)}
            </span>
          </li>
        ))}
      </ul>
    </ChatCard>
  );
}

/** 다음 글을 보내며 남긴 지난 답. 글만 있고 누를 것은 없다 */
function PastReplyCard({ reply }: Readonly<{ reply: PastReply }>) {
  return (
    <ChatCard title={reply.title}>
      {reply.rows.length > 0 && <Rows rows={reply.rows} />}
      {reply.lines.map((line) => (
        <p key={line.key} className="text-muted-foreground">
          <Sentences text={line.text} />
        </p>
      ))}
    </ChatCard>
  );
}

type CurrentReplyProps = Omit<
  ConditionsChatProps,
  'waitText' | 'onPickExample' | 'spec'
> & { named: boolean };

/** 지금 답: 안내 · 채운 조건 · 남은 제안 · 되물음. 아무것도 없으면 찾지 못했다고 알린다 */
function CurrentReply({
  chat,
  ai,
  quote,
  catalog,
  priceState,
  named,
  onUpdateItem,
  onDueDateChange,
  onSelectItem,
  disabled = false,
}: Readonly<CurrentReplyProps>) {
  // 누른 버튼이 사라지면 키보드 자리를 잃지 않게 옮길 곳
  const filledRef = useRef<HTMLDivElement>(null);
  const applyRef = useRef<HTMLButtonElement>(null);
  const { result, notice, applied, suggestions, asks } = chat;
  if (!result) return null;
  const materials = catalog?.materials ?? [];
  const evidence = specEvidence(result);
  const filled = applied ? filledRows(applied, catalog) : [];

  // 되돌린 제안을 다시 채운다 (저장이 실패해 값이 되돌아갔을 때도)
  const fill = (targets: Suggestion[]) => {
    const plan = applyPlan(targets, quote, materials);
    flushSync(() => {
      for (const { itemNo, patch } of plan.items) onUpdateItem(itemNo, patch);
      if (plan.dueDate) onDueDateChange(plan.dueDate);
      ai.markApplied(appliedChange(plan, quote));
    });
    filledRef.current?.focus();
  };
  // 채우기 전 값으로 다시 저장한다. 고객이 고친 칸이 아니므로 제안이 다시 보인다
  const undo = (change: AppliedChange) => {
    flushSync(() => {
      for (const { itemNo, before } of change.items)
        onUpdateItem(itemNo, before);
      if (change.dueDate) onDueDateChange(change.dueDate.before);
      ai.markApplied(null);
    });
    applyRef.current?.focus();
  };
  // 고객이 고른 선택지는 고객이 고친 칸이다
  const pick = (ask: Ask, choice: AskChoice) => {
    const item = quote.items.find((i) => i.itemNo === ask.itemNo);
    if (choice.patch && item) {
      ai.markEdited(editedKeys(item, choice.patch));
      onUpdateItem(item.itemNo, choice.patch);
    }
    if (choice.dueDate) {
      ai.markEdited([DUE_KEY]);
      onDueDateChange(choice.dueDate);
    }
    ai.choose(ask.key, choice.label);
  };
  // 수량 칸에 넣은 값: 제작 조건 탭 수량 칸과 같이 고객이 고친 칸으로 저장한다
  const fillQuantity = (item: DraftQuoteItem, quantity: number) => {
    const patch = { quantity };
    ai.markEdited(editedKeys(item, patch));
    onUpdateItem(item.itemNo, patch);
  };

  const usable = suggestions.filter((s) => s.usable);
  const unusable = suggestions.filter((s) => !s.usable);
  const empty =
    !notice && !applied && suggestions.length === 0 && asks.length === 0;
  // 되살린 결과에는 제안이 없어 안내 · 되물음만 보인다
  if (ai.restored && !notice && asks.length === 0) return null;

  return (
    <>
      {notice && <NoticeCard notice={notice} />}
      {applied && (
        <ChatCard
          title={FILLED_TITLE}
          // 마지막 파일을 빼고 희망 수령일만 남으면 붙일 파일 이름이 없다
          aside={
            !named && quote.items[0] && <ItemNameAside item={quote.items[0]} />
          }
        >
          <div ref={filledRef} tabIndex={-1} className="focus:outline-none">
            <GroupedRows
              rows={filled}
              quote={quote}
              named={named}
              onSelectItem={onSelectItem}
            />
          </div>
          <EvidenceGroup
            rows={filled}
            evidence={evidence}
            quote={quote}
            named={named}
          />
          {unusable.length > 0 && (
            <UnusableRows suggestions={unusable} catalog={catalog} />
          )}
          {/* 되돌리기는 덜 중요한 행동이라 글자 버튼, 버튼 줄 오른쪽 끝 (docs/ui-rules.md 2.2 · 2.5).
              카드 안 행동이라 작은 크기(sm) */}
          <Button
            variant="quiet"
            size="sm"
            onClick={() => undo(applied)}
            disabled={disabled}
            className="justify-self-end"
          >
            되돌리기
          </Button>
        </ChatCard>
      )}
      {!applied && suggestions.length > 0 && (
        <ChatCard title={SUGGESTION_TITLE}>
          <GroupedRows
            rows={usable.map((s) => suggestionRow(s, catalog))}
            quote={quote}
            named={named}
            onSelectItem={onSelectItem}
          />
          <EvidenceGroup
            rows={usable.map((s) => suggestionRow(s, catalog))}
            evidence={evidence}
            quote={quote}
            named={named}
          />
          {unusable.length > 0 && (
            <UnusableRows suggestions={unusable} catalog={catalog} />
          )}
          {usable.length > 0 && (
            <Button
              ref={applyRef}
              variant="soft"
              size="sm"
              onClick={() => fill(usable)}
              disabled={disabled}
              className="justify-self-start"
            >
              다시 채우기
            </Button>
          )}
        </ChatCard>
      )}
      {asks.length > 0 && (
        <AsksCard
          asks={asks}
          quote={quote}
          priceState={priceState}
          named={named}
          onPick={pick}
          onQuantity={fillQuantity}
          onSelectItem={onSelectItem}
          canAnswer={!ai.limitReached}
          disabled={disabled}
        />
      )}
      {empty && (
        <ChatCard title={nothingToFill(result) ? NOT_FOUND_TITLE : SAME_TITLE}>
          {nothingToFill(result) && (
            // 글을 모두 조건으로 읽으므로 적을 것을 알린다. '준비 중'은 쓰지 않는다 (docs/screens.md 5장 37 · 46번)
            <p className="text-muted-foreground">
              재질 · 수량 · 후처리 · 희망 수령일을 적어주세요.
            </p>
          )}
        </ChatCard>
      )}
    </>
  );
}

/** 회차 한도 · 조건 바뀜 · 해석 실패 · 운영자 확인 안내. 모두 고객이 알고 진행해야 해서 경고색이다 */
function NoticeCard({ notice }: Readonly<{ notice: InterpretNotice }>) {
  return (
    <p className="rounded-card bg-warning-bg p-3 text-label text-warning">
      <strong className="font-semibold">{notice.title}</strong>
      {notice.body && (
        <>
          {' '}
          <br />
          <Sentences text={notice.body} />
        </>
      )}
    </p>
  );
}

/** 파일이 하나일 때 카드 제목 오른쪽 파일 이름 (와이어프레임 v1.1 '제작 조건을 채웠어요 · bracket_v3.stl') */
function ItemNameAside({ item }: Readonly<{ item: DraftQuoteItem }>) {
  return (
    <MiddleTruncate
      text={item.file.name}
      className="font-mono text-caption text-muted-foreground"
    />
  );
}

/** 칸 이름 · 값 줄. 칸 이름 폭을 같게 해 값이 세로로 한 줄에 선다 */
function Rows({ rows }: Readonly<{ rows: FilledRow[] }>) {
  return (
    <dl className="grid gap-1.5">
      {rows.map((row) => (
        <div key={row.key} className="flex items-baseline gap-2">
          <dt className="w-20 shrink-0 text-muted-foreground">{row.label}</dt>
          <dd className="min-w-0 font-semibold text-foreground">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** 희망 수령일은 파일 이름 없이 맨 위, 그 아래는 파일마다. 파일이 하나면 이름을 붙이지 않는다 */
function GroupedRows({
  rows,
  quote,
  named,
  onSelectItem,
}: Readonly<{
  rows: FilledRow[];
  quote: DraftQuote;
  named: boolean;
  onSelectItem: (itemNo: number) => void;
}>) {
  const groups = [
    { key: 'quote', item: null, rows: rows.filter((r) => r.itemNo === null) },
    ...quote.items.map((item) => ({
      key: `item:${item.itemNo}`,
      item,
      rows: rows.filter((r) => r.itemNo === item.itemNo),
    })),
  ].filter((group) => group.rows.length > 0);
  return (
    <div className="grid gap-3">
      {groups.map((group) => (
        <div key={group.key} className="grid gap-1.5">
          {group.item && named && (
            <FileName
              item={group.item}
              onSelect={onSelectItem}
              truncateMiddle
            />
          )}
          <Rows rows={group.rows} />
        </div>
      ))}
    </div>
  );
}

/** 함께 바뀔 재질에 못 쓰는 후처리 · 적층 두께 제안. 채우지 않고 까닭만 보인다 */
function UnusableRows({
  suggestions,
  catalog,
}: Readonly<{ suggestions: Suggestion[]; catalog: Catalog | null }>) {
  return (
    <ul className="grid gap-1">
      {suggestions.map((s) => {
        const row = suggestionRow(s, catalog);
        return (
          <li key={s.key} className="text-caption text-warning">
            {row.label} {row.value} · 고른 재질에는 쓸 수 없어요
          </li>
        );
      })}
    </ul>
  );
}

/**
 * 파일 이름. 누르면 그 파일을 고른다.
 * truncateMiddle이면 한 줄에 넣고 길 때 가운데를 줄여 끝(판 표시 · 확장자)을 남긴다
 */
function FileName({
  item,
  onSelect,
  truncateMiddle = false,
}: Readonly<{
  item: DraftQuoteItem;
  onSelect: (itemNo: number) => void;
  truncateMiddle?: boolean;
}>) {
  return (
    <button
      type="button"
      onClick={() => onSelect(item.itemNo)}
      className={cn(
        'rounded-badge text-left font-mono text-caption text-muted-foreground underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
        truncateMiddle && 'max-w-full justify-self-start truncate',
      )}
    >
      {truncateMiddle ? (
        <MiddleTruncate text={item.file.name} />
      ) : (
        item.file.name
      )}
    </button>
  );
}

type AsksCardProps = {
  asks: Ask[];
  quote: DraftQuote;
  /** 품목이 금액을 낼 수 있는지 (재질 선택지 금액을 부를지) */
  priceState: (itemNo: number) => ItemPriceState;
  named: boolean;
  onPick: (ask: Ask, choice: AskChoice) => void;
  /** 수량 물음의 칸에 넣은 수량 */
  onQuantity: (item: DraftQuoteItem, quantity: number) => void;
  onSelectItem: (itemNo: number) => void;
  /** 다시 해석할 수 있다 (회차 한도가 아님). 아니면 직접 답하라고 안내하지 않는다 */
  canAnswer: boolean;
  disabled: boolean;
};

/**
 * 되물음 (와이어프레임 v1.1 '재질을 골라 주세요'). 선택지는 고르면 바로 저장하고, 재질 선택지에는 그 재질로 만들 때의 금액을 붙인다.
 * 수량은 묻는 자리에서 칸으로 넣는다. 선택지도 칸도 없는 물음은 그 물음 바로 아래에 입력창으로 답하라고 알린다
 * (docs/screens.md 5장 21 · 47 · 103번)
 */
function AsksCard({
  asks,
  quote,
  priceState,
  named,
  onPick,
  onQuantity,
  onSelectItem,
  canAnswer,
  disabled,
}: Readonly<AsksCardProps>) {
  const calls: ChoicePriceCall[] = [];
  const priceKeys = new Map<string, string>();
  // 다른 파일이 분석 중이라 재질 금액을 기다리는 물음
  const waitingAsks = new Set<string>();
  for (const ask of asks) {
    const item = quote.items.find((i) => i.itemNo === ask.itemNo);
    if (!item || priceState(item.itemNo) !== 'ready') continue;
    // 금액은 그 재질로 만들 때의 견적 합계(부가세 포함)라 다른 품목 조건도 함께 보낸다 (S15P31D110-330)
    const context = choicePriceContext(quote.items, item.itemNo, priceState);
    if (context.waiting) {
      if (ask.choices.some((choice) => choice.patch?.materialCode))
        waitingAsks.add(ask.key);
      continue;
    }
    ask.choices.forEach((choice, index) => {
      const options = { ...item.options, ...choice.patch };
      if (!choice.patch?.materialCode || !options.materialCode) return;
      if (!options.quantity) return;
      const call: ChoicePriceCall = {
        request: {
          itemNo: item.itemNo,
          materialCode: options.materialCode,
          quantity: options.quantity,
          finishCodes: options.finishCodes,
          layerHeightMm: options.layerHeightMm,
        },
        context,
      };
      calls.push(call);
      priceKeys.set(`${ask.key}:${index}`, choicePriceKey(quote.quoteNo, call));
    });
  }
  const prices = useChoicePrices(quote.quoteNo, calls);
  const priceOf = (ask: Ask, index: number) => {
    const key = priceKeys.get(`${ask.key}:${index}`);
    return key === undefined ? undefined : prices.get(key);
  };

  return (
    <ChatCard title={ASKS_TITLE}>
      <ul className="grid gap-4">
        {asks.map((ask) => {
          const askedItem = quote.items.find((i) => i.itemNo === ask.itemNo);
          // 파일이 여럿일 때만 물음 앞에 파일 이름을 붙인다
          const item = named ? askedItem : undefined;
          const quantity = askedItem?.options.quantity;
          // 금액을 알아보는 선택지가 있으면 받기 전부터 자리를 잡아 둔다 (받은 뒤 높이가 늘어 대화 끝이 가려지지 않게)
          const priced = ask.choices.some(
            (_, index) =>
              priceKeys.has(`${ask.key}:${index}`) &&
              priceOf(ask, index) !== null,
          );
          const selected = ask.choices.findIndex((choice) => choice.selected);
          return (
            <li key={ask.key} className="grid gap-2">
              <p className="text-foreground">
                {item && (
                  <>
                    <FileName item={item} onSelect={onSelectItem} />
                    {' · '}
                  </>
                )}
                <Sentences text={ask.message} />
                {ask.answer && <span className="sr-only"> (답함)</span>}
              </p>
              {ask.choices.length > 0 && (
                <ChoiceChips
                  legend={`${item?.file.name ?? ''} ${ask.message}`.trim()}
                  options={ask.choices.map((choice, index) => {
                    const price = priceOf(ask, index);
                    let detail: string | undefined;
                    if (price) detail = formatMoney(price.amount);
                    else if (
                      price === undefined &&
                      priceKeys.has(`${ask.key}:${index}`)
                    ) {
                      detail = '계산 중';
                    }
                    return {
                      value: String(index),
                      label: choice.label,
                      detail,
                    };
                  })}
                  value={selected === -1 ? null : String(selected)}
                  onValueChange={(value) => {
                    const choice = ask.choices[Number(value)];
                    if (choice) onPick(ask, choice);
                  }}
                  disabled={disabled}
                />
              )}
              {ask.input === 'quantity' && askedItem && (
                <AskQuantity
                  value={askedItem.options.quantity}
                  label={item ? `${item.file.name} 수량` : '수량'}
                  onApply={(next) => onQuantity(askedItem, next)}
                  disabled={disabled}
                />
              )}
              {needsTextAnswer(ask) && canAnswer && (
                <ChatNote>입력창에 답을 적어주세요.</ChatNote>
              )}
              {waitingAsks.has(ask.key) && (
                <p className="text-caption text-muted-foreground">
                  {PRICE_WAITING_TEXT}
                </p>
              )}
              {priced && quantity && (
                <p className="text-caption text-muted-foreground">
                  {choicePriceBasis(
                    ask.choices.some(
                      (_, index) => priceOf(ask, index)?.partial === true,
                    ),
                  )}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </ChatCard>
  );
}

/**
 * 수량을 묻는 자리의 수량 칸 (docs/screens.md 5장 103번). 제작 조건 탭 수량과 같은 값 · 같은 범위이고,
 * '적용'이나 Enter로 넣는다(치는 동안 저장하지 않는다). 넣은 수량이 저장되면 물음이 답한 것이 된다
 */
function AskQuantity({
  value,
  label,
  onApply,
  disabled,
}: Readonly<{
  value: number | null;
  /** 칸 이름 (화면 읽기 프로그램용). 파일이 여럿이면 파일 이름을 붙인다 */
  label: string;
  onApply: (quantity: number) => void;
  disabled: boolean;
}>) {
  const errorId = useId();
  const [text, setText] = useState(value === null ? '' : String(value));
  const [error, setError] = useState(false);
  // 제작 조건 탭에서 고치거나 저장 실패로 되돌아가면 칸도 그 값으로 맞춘다
  const [shown, setShown] = useState(value);
  if (value !== shown) {
    setShown(value);
    setText(value === null ? '' : String(value));
    setError(false);
  }
  const apply = () => {
    const quantity = parseQuantity(text);
    setError(quantity === null);
    if (quantity !== null && quantity !== value) onApply(quantity);
  };
  return (
    <div className="grid gap-2">
      <div className="flex items-center gap-2">
        <Input
          type="number"
          inputMode="numeric"
          min={MIN_QUANTITY}
          max={MAX_QUANTITY}
          value={text}
          aria-label={label}
          aria-invalid={error || undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => {
            setText(event.currentTarget.value);
            setError(false);
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
            event.preventDefault();
            apply();
          }}
          disabled={disabled}
          className="w-24 text-center tabular-nums"
        />
        <span className="text-label text-muted-foreground">개</span>
        {/* 카드 안에서 문제를 푸는 작은 행동이라 옅은 파랑 작은 버튼 (docs/ui-rules.md 2.2) */}
        <Button variant="soft" size="sm" onClick={apply} disabled={disabled}>
          적용
        </Button>
      </div>
      {error && (
        // 제출 단계 없이 버튼 · Enter에서 막히므로 바로 읽는다 (docs/ui-rules.md 10.4)
        <p
          id={errorId}
          role="alert"
          className="flex items-start gap-1.5 text-label text-danger"
        >
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>{QUANTITY_RANGE_ERROR}</span>
        </p>
      )}
    </div>
  );
}
