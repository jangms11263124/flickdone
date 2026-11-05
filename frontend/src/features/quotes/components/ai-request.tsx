'use client';

import { useId, useRef, useState, type Ref } from 'react';
import { flushSync } from 'react-dom';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Label } from '@/components/ui/label';
import { MiddleTruncate } from '@/components/ui/middle-truncate';
import { Sentences } from '@/components/ui/sentences';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import type { Finish, Material } from '../api/catalog-api';
import type {
  DraftQuote,
  InterpretResult,
  ItemOptionsPatch,
} from '../api/quotes-api';
import type { QuoteInterpret } from '../hooks/use-quote-interpret';
import { tomorrow } from '../utils/due-date';
import {
  DUE_KEY,
  MAX_INTERPRET_TEXT,
  answerText,
  applyPlan,
  appliedChange,
  appliedMessage,
  buildAsks,
  describeSuggestion,
  editedKeys,
  interpretNotice,
  isStillApplied,
  listSuggestions,
  type AppliedChange,
  type Ask,
  type AskChoice,
  type Suggestion,
} from '../utils/interpret';

type Catalog = { materials: Material[]; finishes: Finish[] };

type AiRequestProps = {
  ai: QuoteInterpret;
  quote: DraftQuote;
  catalog: Catalog | null;
  /** 품목 옵션 저장 (제안대로 바꾸기 · 되돌리기 · 되물음 선택지) */
  onUpdateItem: (itemNo: number, patch: ItemOptionsPatch) => void;
  onDueDateChange: (date: string | null) => void;
  /** 파일 이름을 누르면 그 파일을 고른다 (아래 칸 · 미리보기가 그 파일로 바뀜) */
  onSelectItem: (itemNo: number) => void;
  /** 아래 바가 운영자 확인 안내를 보이는 중이면 카드에서는 같은 안내를 숨긴다 */
  reviewShown?: boolean;
  /**
   * 해석을 보내지 않는다(저장 · 파일 올리기 · 파일 분석 중). 해석하는 사이 견적이 바뀌면 서버가 결과를 버리고(stale) 회차만 쓰며,
   * 마지막 회차면 운영자 확인으로 고정된다 (docs/screens.md 5장 22번)
   */
  sendDisabled?: boolean;
  /** 보내기를 기다리는 까닭 (예: "파일 분석이 끝나면 보낼 수 있어요"). 못 누르는 버튼 옆에 보인다 */
  sendWait?: string;
  disabled?: boolean;
};

/**
 * 요청 글 · AI 제안 · 되물음 (와이어프레임 02 "어떤 아이디어인가요?", F1-03 · F1-05).
 * 제안은 고객이 "제안대로 바꾸기"를 눌러야 저장하고, 해석을 요청한 뒤 고객이 고친 칸의 제안은 보여 주지 않는다.
 * 버튼은 쓴 글을 보내는 자리(입력 칸 오른쪽 아래)에 두고, 보낼 글이 있을 때만 켠다.
 * 결과를 받으면 요청 글은 한 줄로 접어 입력 칸을 하나만 보이게 한다. 안내 · 오류는 문장마다 줄을 바꾼다(Sentences).
 * 새로고침 뒤에는 마지막 회차의 안내 · 되물음만 되살아난다(ai.restored, 제안 · 보낸 요청 글 없음)
 */
export function AiRequest({
  ai,
  quote,
  catalog,
  onUpdateItem,
  onDueDateChange,
  onSelectItem,
  reviewShown = false,
  sendDisabled = false,
  sendWait = '',
  disabled = false,
}: Readonly<AiRequestProps>) {
  const [text, setText] = useState(quote.requestText ?? '');
  // 마지막으로 해석을 받은 요청 글. 같은 글을 다시 보내면 결과는 같고 물어볼 횟수만 준다
  const [sentText, setSentText] = useState<string | null>(null);
  // 결과를 받은 뒤 요청 글을 고치는 중인지. 아니면 한 줄로 접는다
  const [editing, setEditing] = useState(false);
  const textId = useId();
  const textRef = useRef<HTMLTextAreaElement>(null);
  const { result, restored } = ai;
  const limitReached = result?.roundLimitReached === true;
  // 마지막 결과가 제안을 받지 못한 응답(조건 바뀜 · 해석 실패)이면 같은 글로 바로 다시 받을 수 있게 편다.
  // "다시 제안 받기" · "답 보내기" 어느 쪽으로 받은 결과든 같다
  const retryable =
    !limitReached &&
    (result?.stale === true || result?.manualInputRequired === true);
  const trimmed = text.trim();
  const canSubmit =
    trimmed !== '' &&
    (retryable || trimmed !== sentText) &&
    !limitReached &&
    !sendDisabled;
  // 회차 한도면 더 보낼 수 없으므로 고치던 중이어도 접는다.
  // 새로고침 뒤 되살린 결과에는 보낸 요청 글이 없어 접지 않고, 회차 한도면 요청 글 칸을 두지 않는다
  const inputHidden = restored && limitReached;
  const collapsed =
    result !== null && !restored && (limitReached || (!editing && !retryable));

  const submit = () => {
    void ai.request(trimmed).then((next) => {
      if (!next || next.stale || next.manualInputRequired) return;
      setSentText(trimmed);
      setEditing(false);
    });
  };
  const edit = () => {
    flushSync(() => setEditing(true));
    textRef.current?.focus();
  };
  const cancel = () => {
    if (sentText !== null) setText(sentText);
    setEditing(false);
  };

  return (
    <div className="grid gap-3 rounded-card border border-border bg-card p-4">
      <Label
        htmlFor={collapsed || inputHidden ? undefined : textId}
        className="text-title"
      >
        어떤 아이디어인가요?
      </Label>
      {collapsed && (
        // 긴 요청 글이 카드 폭을 밀어내지 않게 이 줄도 줄어들 수 있어야 한다 (min-w-0)
        <div className="flex min-w-0 items-center gap-3">
          <p className="min-w-0 flex-1 truncate text-label text-muted-foreground">
            {text}
          </p>
          {!limitReached && (
            <Button
              variant="quiet"
              aria-label="요청 글 고치기"
              onClick={edit}
              disabled={disabled}
              className="shrink-0"
            >
              고치기
            </Button>
          )}
        </div>
      )}
      {!collapsed && !inputHidden && (
        <>
          <Textarea
            ref={textRef}
            id={textId}
            value={text}
            maxLength={MAX_INTERPRET_TEXT}
            placeholder="예: 흰색 레진으로 5개, 표면은 매끈하게. 다음 주 금요일까지 받고 싶어요"
            onChange={(event) => setText(event.currentTarget.value)}
            // 읽는 동안 고치면 보낸 글과 화면의 글이 달라진다
            disabled={disabled || ai.interpreting}
            className="min-h-20"
          />
          <div className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1">
            {sendWait && (
              <p className="mr-auto text-caption text-muted-foreground">
                {sendWait}
              </p>
            )}
            {result && editing && !retryable && (
              <Button
                variant="quiet"
                aria-label="요청 글 고치기 취소"
                onClick={cancel}
                disabled={ai.interpreting}
              >
                취소
              </Button>
            )}
            <Button
              onClick={submit}
              loading={ai.interpreting}
              loadingText="읽는 중"
              disabled={disabled || !canSubmit}
            >
              {result ? '다시 제안 받기' : 'AI 제안 받기'}
            </Button>
          </div>
        </>
      )}

      {ai.interpreting && (
        // 읽는 동안 조건 · 파일은 잠근다 (그사이 견적이 바뀌면 결과가 버려지고 회차만 쓰인다)
        <p role="status" className="text-label text-muted-foreground">
          <Sentences text="AI가 요청 글을 읽고 있어요. 다 읽으면 조건을 고칠 수 있어요." />
        </p>
      )}
      {ai.error && (
        <p
          role="alert"
          className="rounded-card bg-danger-bg p-3 text-label text-danger"
        >
          <Sentences text={ai.error} />
        </p>
      )}

      {result && (
        <InterpretView
          ai={ai}
          quote={quote}
          catalog={catalog}
          onUpdateItem={onUpdateItem}
          onDueDateChange={onDueDateChange}
          onSelectItem={onSelectItem}
          reviewShown={reviewShown}
          sendDisabled={sendDisabled}
          sendWait={sendWait}
          disabled={disabled || ai.interpreting}
        />
      )}
    </div>
  );
}

/**
 * 파일 이름. 누르면 그 파일을 고른다.
 * truncateMiddle이면 한 줄에 넣고 길 때 가운데를 줄여 끝(판 표시 · 확장자)을 남긴다.
 * 이때도 버튼에 truncate를 줘야 그리드 칸보다 넓어지지 않는다
 */
function FileName({
  name,
  onSelect,
  className,
  truncateMiddle = false,
}: Readonly<{
  name: string;
  onSelect: () => void;
  className?: string;
  truncateMiddle?: boolean;
}>) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        'rounded-badge text-left font-mono underline-offset-2 hover:underline focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none',
        className,
      )}
    >
      {truncateMiddle ? <MiddleTruncate text={name} /> : name}
    </button>
  );
}

/** 해석 결과: 안내 · 제안 · 되물음 */
function InterpretView({
  ai,
  quote,
  catalog,
  onUpdateItem,
  onDueDateChange,
  onSelectItem,
  reviewShown,
  sendDisabled,
  sendWait,
  disabled,
}: Readonly<Required<AiRequestProps>>) {
  // 누른 버튼이 사라지면 키보드 자리를 잃지 않게 옮길 곳
  const appliedRef = useRef<HTMLParagraphElement>(null);
  const applyRef = useRef<HTMLButtonElement>(null);
  const result = ai.result;
  if (!result) return null;
  // 재질 목록을 못 불러왔어도 적용은 막지 않는다. 조합은 서버가 검증한다
  const materials = catalog?.materials ?? [];
  const suggestions = listSuggestions(result, quote, {
    edited: ai.edited,
    materials,
    minDueDate: tomorrow(),
  });
  const asks = buildAsks(result, quote, materials, ai.chosen);
  const notice = interpretNotice(result, {
    reviewShown,
    restored: ai.restored,
  });
  // 바꾼 값이 그대로일 때만 안내 · 되돌리기를 보인다 (저장이 실패해 되돌아갔거나 그 뒤에 고쳤으면 숨김).
  // 앞서 받은 결과에서 바꾼 것은 다른 탭이 보낸 더 나중 회차를 되살리면 숨긴다
  const applied =
    ai.applied && !ai.restored && isStillApplied(ai.applied, quote)
      ? ai.applied
      : null;
  // 되살린 결과에는 제안이 없다. 안내 · 되물음도 없으면 보일 것이 없다
  if (ai.restored && !notice && !applied && asks.length === 0) return null;

  // 바꾼 제안은 화면 값이 같아져 목록에서 빠지고, 저장이 실패해 되돌아가면 다시 보인다
  const apply = (targets: Suggestion[]) => {
    const plan = applyPlan(targets, quote, materials);
    flushSync(() => {
      for (const { itemNo, patch } of plan.items) onUpdateItem(itemNo, patch);
      if (plan.dueDate) onDueDateChange(plan.dueDate);
      ai.markApplied(appliedChange(plan, quote));
    });
    appliedRef.current?.focus();
  };

  // 바꾸기 전 값으로 다시 저장한다. 고객이 고친 칸이 아니므로 제안이 다시 보인다
  const undo = (change: AppliedChange) => {
    flushSync(() => {
      for (const { itemNo, before } of change.items) {
        onUpdateItem(itemNo, before);
      }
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

  return (
    // 새 결과를 기다리는 동안 지금 결과는 흐리게 둔다 (곧 바뀔 결과라서)
    <div
      aria-busy={ai.interpreting || undefined}
      className={cn(
        'grid gap-4 border-t border-border pt-4 motion-safe:transition-opacity',
        ai.interpreting && 'opacity-60',
      )}
    >
      {notice && (
        <p
          role="status"
          className="rounded-card bg-warning-bg p-3 text-label text-warning"
        >
          <strong className="font-semibold">{notice.title}</strong>
          {notice.body && (
            <>
              {' '}
              <br />
              <Sentences text={notice.body} />
            </>
          )}
        </p>
      )}

      {applied && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <p
            ref={appliedRef}
            tabIndex={-1}
            role="status"
            className="text-label text-success focus:outline-none"
          >
            {appliedMessage(applied)}
          </p>
          <Button
            variant="quiet"
            onClick={() => undo(applied)}
            disabled={disabled}
            className="ml-auto"
          >
            되돌리기
          </Button>
        </div>
      )}

      <Suggestions
        suggestions={suggestions}
        quote={quote}
        catalog={catalog}
        quiet={
          notice !== null || asks.length > 0 || applied !== null || ai.restored
        }
        onApply={apply}
        applyRef={applyRef}
        onSelectItem={onSelectItem}
        disabled={disabled}
      />

      {asks.length > 0 && (
        <Asks
          // 새 결과가 오면 직접 쓴 답을 비운다 (앞 회차 물음에 대한 답이라서)
          key={result.round}
          asks={asks}
          quote={quote}
          onPick={pick}
          onAnswer={result.roundLimitReached ? undefined : ai.request}
          onSelectItem={onSelectItem}
          sendDisabled={sendDisabled}
          sendWait={sendWait}
          disabled={disabled}
        />
      )}
    </div>
  );
}

function Suggestions({
  suggestions,
  quote,
  catalog,
  quiet,
  onApply,
  applyRef,
  onSelectItem,
  disabled,
}: Readonly<{
  suggestions: Suggestion[];
  quote: DraftQuote;
  catalog: Catalog | null;
  /** 다른 안내 · 되물음 · 바꾼 칸 안내가 있으면 "다른 제안이 없어요"는 생략한다 */
  quiet: boolean;
  onApply: (targets: Suggestion[]) => void;
  applyRef: Ref<HTMLButtonElement>;
  onSelectItem: (itemNo: number) => void;
  disabled: boolean;
}>) {
  if (suggestions.length === 0) {
    return quiet ? null : (
      <p className="text-label text-muted-foreground">
        지금 조건과 다른 제안이 없어요
      </p>
    );
  }

  // 견적 전체에 걸리는 희망 수령일은 파일 이름 없이 맨 위에, 그 아래는 품목 순서대로
  const groups = [
    {
      key: 'quote',
      item: null,
      rows: suggestions.filter((s) => s.itemNo === null),
    },
    ...quote.items.map((item) => ({
      key: `item:${item.itemNo}`,
      item,
      rows: suggestions.filter((s) => s.itemNo === item.itemNo),
    })),
  ].filter((group) => group.rows.length > 0);
  const usable = suggestions.filter((s) => s.usable);
  // 파일이 하나면 누구의 제안인지 헷갈릴 일이 없어 파일 이름을 빼고, 여럿이면 어느 파일 제안인지 보인다
  const named = quote.items.length > 1;

  return (
    <div className="grid gap-3">
      <Badge tone="lavender" icon={null}>
        AI 제안
      </Badge>
      {groups.map(({ key, item, rows }) => (
        <div key={key} className="grid gap-1.5">
          {item && named && (
            <FileName
              name={item.file.name}
              onSelect={() => onSelectItem(item.itemNo)}
              truncateMiddle
              className="max-w-full justify-self-start truncate text-caption text-muted-foreground"
            />
          )}
          <ul className="grid gap-1.5">
            {rows.map((suggestion) => (
              <SuggestionRow
                key={suggestion.key}
                suggestion={suggestion}
                catalog={catalog}
              />
            ))}
          </ul>
        </div>
      ))}
      {usable.length > 0 && (
        <Button
          ref={applyRef}
          onClick={() => onApply(usable)}
          disabled={disabled}
          className="justify-self-end"
        >
          제안대로 바꾸기
        </Button>
      )}
    </div>
  );
}

/** 제안 한 줄. 칸 이름 폭을 같게 해 값이 세로로 한 줄에 선다 */
function SuggestionRow({
  suggestion,
  catalog,
}: Readonly<{
  suggestion: Suggestion;
  catalog: Catalog | null;
}>) {
  const { label, value } = describeSuggestion(suggestion, catalog);
  return (
    <li className="flex items-baseline gap-2 text-label">
      <span className="w-20 shrink-0 text-muted-foreground">{label}</span>
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <span className="font-semibold">{value}</span>
        {!suggestion.usable && (
          <span className="text-caption text-warning">
            고른 재질에는 쓸 수 없어요
          </span>
        )}
      </span>
    </li>
  );
}

// 선택지 칩: 고르면 파란 테두리 (item-conditions의 후처리 칩과 같은 모양)
const chipClassName =
  'inline-flex min-h-11 items-center rounded-button border border-input bg-background px-3.5 text-label transition-colors hover:bg-secondary aria-pressed:border-primary aria-pressed:bg-info-bg focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60';

/** 되물음 (와이어프레임 "답이 필요해요"). 선택지로 답하고, 선택지가 없는 물음은 직접 답한 뒤 "답 보내기"로 다시 해석한다 */
function Asks({
  asks,
  quote,
  onPick,
  onAnswer,
  onSelectItem,
  sendDisabled,
  sendWait,
  disabled,
}: Readonly<{
  asks: Ask[];
  quote: DraftQuote;
  onPick: (ask: Ask, choice: AskChoice) => void;
  /** 다시 해석. 회차 한도에 닿았으면 없다 */
  onAnswer?: (text: string) => Promise<InterpretResult | null>;
  onSelectItem: (itemNo: number) => void;
  /** 고른 답을 저장하는 중 · 파일 분석 중이면 보내지 않는다 (해석과 겹치면 결과가 버려진다) */
  sendDisabled: boolean;
  /** 보내기를 기다리는 까닭. 비어 있으면 보이지 않는다 */
  sendWait: string;
  disabled: boolean;
}>) {
  const [answer, setAnswer] = useState('');
  const [answerError, setAnswerError] = useState<string | null>(null);
  const titleId = useId();
  // 고른 답 · 채운 칸 · 직접 쓴 답을 합쳐 보낸다. 보낼 답이 없으면 버튼을 켜지 않는다
  const text = answerText(asks, answer);
  // 버튼으로 답할 수 없는 물음이 있을 때만 직접 답하는 칸을 보인다
  const needsText = asks.some((ask) => ask.choices.length === 0);

  const reask = () => {
    // 합친 길이를 본다 (서버 한도와 같음)
    if (text.length > MAX_INTERPRET_TEXT) {
      setAnswerError('답을 더 짧게 써주세요');
      return;
    }
    setAnswerError(null);
    void onAnswer?.(text).then((next) => {
      if (next) setAnswer('');
    });
  };

  return (
    <section
      aria-labelledby={titleId}
      className="grid gap-3 rounded-card bg-secondary px-3 py-2.5"
    >
      <h3 id={titleId}>
        <Badge tone="warning" icon={null}>
          답이 필요해요
        </Badge>
      </h3>
      <ul className="grid gap-3">
        {asks.map((ask) => {
          // 파일이 하나면 물음 앞에 파일 이름을 붙이지 않는다 (제안 목록과 같은 기준)
          const item =
            quote.items.length > 1
              ? quote.items.find((i) => i.itemNo === ask.itemNo)
              : undefined;
          return (
            <li key={ask.key} className="grid gap-2">
              <p className="text-label">
                {item && (
                  <>
                    <FileName
                      name={item.file.name}
                      onSelect={() => onSelectItem(item.itemNo)}
                      className="font-semibold"
                    />
                    {' · '}
                  </>
                )}
                <Sentences text={ask.message} />
                {ask.answer && <span className="sr-only"> (답함)</span>}
              </p>
              {ask.choices.length > 0 && (
                <div
                  role="group"
                  aria-label={`${item?.file.name ?? ''} ${ask.message}`.trim()}
                  className="flex flex-wrap gap-2"
                >
                  {ask.choices.map((choice) => (
                    <button
                      key={choice.label}
                      type="button"
                      aria-pressed={choice.selected}
                      onClick={() => onPick(ask, choice)}
                      disabled={disabled}
                      className={chipClassName}
                    >
                      {choice.label}
                    </button>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {onAnswer && (
        <>
          {needsText && (
            <Field label="직접 답하기" error={answerError ?? undefined}>
              <Textarea
                value={answer}
                maxLength={MAX_INTERPRET_TEXT}
                placeholder="예: 2개는 흰색, 나머지는 투명으로 해주세요"
                onChange={(event) => {
                  setAnswer(event.currentTarget.value);
                  setAnswerError(null);
                }}
                disabled={disabled}
                className="min-h-16"
              />
            </Field>
          )}
          <div className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1">
            {sendWait && (
              <p className="mr-auto text-caption text-muted-foreground">
                {sendWait}
              </p>
            )}
            <Button
              onClick={reask}
              disabled={disabled || sendDisabled || text === ''}
            >
              답 보내기
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
