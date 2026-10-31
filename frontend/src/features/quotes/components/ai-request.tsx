'use client';

import { useId, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import type { Finish, Material } from '../api/catalog-api';
import type { DraftQuote, ItemOptionsPatch } from '../api/quotes-api';
import type { QuoteInterpret } from '../hooks/use-quote-interpret';
import { tomorrow } from '../utils/due-date';
import {
  DUE_KEY,
  MAX_INTERPRET_TEXT,
  answerText,
  applyPlan,
  buildAsks,
  describeSuggestion,
  editedKeys,
  interpretNotice,
  listSuggestions,
  type Ask,
  type AskChoice,
  type Suggestion,
  type SuggestionHold,
} from '../utils/interpret';

type Catalog = { materials: Material[]; finishes: Finish[] };

type AiRequestProps = {
  ai: QuoteInterpret;
  quote: DraftQuote;
  catalog: Catalog | null;
  /** 품목 옵션 저장 (제안 적용 · 되물음 선택지) */
  onUpdateItem: (itemNo: number, patch: ItemOptionsPatch) => void;
  onDueDateChange: (date: string) => void;
  disabled?: boolean;
};

/**
 * 요청 글 · AI 제안 · 되물음 (와이어프레임 02 "어떤 아이디어인가요?", F1-03 · F1-05).
 * 제안은 고객이 "제안 적용"을 눌러야 저장하고, 해석을 요청한 뒤 고객이 고친 칸은 한꺼번에 적용할 때 빼고 하나씩 적용하게 한다
 */
export function AiRequest({
  ai,
  quote,
  catalog,
  onUpdateItem,
  onDueDateChange,
  disabled = false,
}: Readonly<AiRequestProps>) {
  const [text, setText] = useState(quote.requestText ?? '');
  const [textError, setTextError] = useState<string | null>(null);
  const textId = useId();
  const { result } = ai;
  const limitReached = result?.roundLimitReached === true;

  const submit = () => {
    const trimmed = text.trim();
    if (!trimmed) {
      setTextError('요청 글을 적어주세요');
      return;
    }
    setTextError(null);
    void ai.request(trimmed);
  };

  return (
    <div className="grid gap-3 rounded-card border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label htmlFor={textId} className="text-title">
          어떤 아이디어인가요?
        </Label>
        <Button
          onClick={submit}
          loading={ai.interpreting}
          loadingText="읽는 중"
          disabled={disabled || limitReached}
        >
          {result ? '다시 제안 받기' : 'AI 제안 받기'}
        </Button>
      </div>
      <Textarea
        id={textId}
        value={text}
        maxLength={MAX_INTERPRET_TEXT}
        placeholder="예: 흰색 레진으로 5개, 표면은 매끈하게. 다음 주 금요일까지 받고 싶어요"
        onChange={(event) => {
          setText(event.currentTarget.value);
          setTextError(null);
        }}
        aria-invalid={textError ? true : undefined}
        aria-describedby={textError ? `${textId}-error` : undefined}
        disabled={disabled}
        className="min-h-20"
      />
      {textError && (
        <p id={`${textId}-error`} className="text-label text-danger">
          {textError}
        </p>
      )}

      {ai.interpreting && (
        <p role="status" className="text-label text-muted-foreground">
          AI가 요청 글을 읽고 있어요. 그동안 직접 골라도 돼요
        </p>
      )}
      {ai.error && (
        <p
          role="alert"
          className="rounded-card bg-danger-bg p-3 text-label text-danger"
        >
          {ai.error}
        </p>
      )}

      {result && (
        <InterpretView
          ai={ai}
          quote={quote}
          catalog={catalog}
          onUpdateItem={onUpdateItem}
          onDueDateChange={onDueDateChange}
          disabled={disabled || ai.interpreting}
        />
      )}
    </div>
  );
}

/** 해석 결과: 안내 · 제안 · 되물음 */
function InterpretView({
  ai,
  quote,
  catalog,
  onUpdateItem,
  onDueDateChange,
  disabled,
}: Readonly<Required<AiRequestProps>>) {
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
  const notice = interpretNotice(result);

  // 적용한 제안은 화면 값이 같아져 목록에서 빠지고, 저장이 실패해 되돌아가면 다시 보인다
  const apply = (targets: Suggestion[]) => {
    const plan = applyPlan(targets, quote, materials);
    for (const { itemNo, patch } of plan.items) onUpdateItem(itemNo, patch);
    if (plan.dueDate) onDueDateChange(plan.dueDate);
    ai.markApplied();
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
    <div className="grid gap-4 border-t border-border pt-4">
      {notice && (
        <p
          role="status"
          className={cn(
            'rounded-card p-3 text-label',
            notice.tone === 'warning'
              ? 'bg-warning-bg text-warning'
              : 'bg-info-bg text-info',
          )}
        >
          <strong className="font-semibold">{notice.title}</strong>
          {notice.body && ` ${notice.body}`}
        </p>
      )}

      <Suggestions
        suggestions={suggestions}
        quote={quote}
        catalog={catalog}
        appliedAny={ai.appliedAny}
        quiet={notice !== null || asks.length > 0}
        onApply={apply}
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
  appliedAny,
  quiet,
  onApply,
  disabled,
}: Readonly<{
  suggestions: Suggestion[];
  quote: DraftQuote;
  catalog: Catalog | null;
  /** 이 결과에서 적용한 제안이 있다 */
  appliedAny: boolean;
  /** 다른 안내 · 되물음이 있으면 "제안할 조건이 없어요"는 생략한다 */
  quiet: boolean;
  onApply: (targets: Suggestion[]) => void;
  disabled: boolean;
}>) {
  if (suggestions.length === 0) {
    if (appliedAny) {
      return (
        <p role="status" className="text-label text-success">
          제안을 적용했어요
        </p>
      );
    }
    return quiet ? null : (
      <p className="text-label text-muted-foreground">
        지금 조건과 다른 제안이 없어요
      </p>
    );
  }

  // 품목 순서대로, 희망 수령일은 맨 뒤
  const groups = [
    ...quote.items.map((item) => ({
      key: `item:${item.itemNo}`,
      title: item.file.name,
      rows: suggestions.filter((s) => s.itemNo === item.itemNo),
    })),
    {
      key: 'quote',
      title: '견적 전체',
      rows: suggestions.filter((s) => s.itemNo === null),
    },
  ].filter((group) => group.rows.length > 0);
  const automatic = suggestions.filter((s) => s.hold === null);
  const heldByEdit = suggestions.some(
    (s) => s.hold === 'edited' || s.hold === 'dropsEdited',
  );

  return (
    <div className="grid gap-3">
      <Badge tone="lavender" icon={null}>
        AI 제안
      </Badge>
      {groups.map((group) => (
        <div key={group.key} className="grid gap-1.5">
          <p className="truncate text-caption text-muted-foreground">
            {group.title}
          </p>
          <ul className="grid gap-1.5">
            {group.rows.map((suggestion) => (
              <SuggestionRow
                key={suggestion.key}
                suggestion={suggestion}
                catalog={catalog}
                onApply={() => onApply([suggestion])}
                disabled={disabled}
              />
            ))}
          </ul>
        </div>
      ))}
      {automatic.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Button onClick={() => onApply(automatic)} disabled={disabled}>
            제안 적용
          </Button>
          {heldByEdit && (
            <span className="text-caption text-muted-foreground">
              직접 고친 칸은 빼고 적용해요
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function SuggestionRow({
  suggestion,
  catalog,
  onApply,
  disabled,
}: Readonly<{
  suggestion: Suggestion;
  catalog: Catalog | null;
  onApply: () => void;
  disabled: boolean;
}>) {
  const { label, value } = describeSuggestion(suggestion, catalog);
  const hold = suggestion.hold && HOLD_TEXT[suggestion.hold];
  return (
    <li className="flex flex-wrap items-center gap-x-2 gap-y-1 text-label">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-semibold">{value}</span>
      {suggestion.evidence && (
        <span className="text-caption text-muted-foreground">
          “{suggestion.evidence}”
        </span>
      )}
      {hold && (
        <span className="ml-auto flex min-h-11 items-center gap-2">
          <span className="text-caption text-warning">{hold}</span>
          {suggestion.hold !== 'unusable' && (
            <Button
              variant="quiet"
              aria-label={`${label} 제안 적용`}
              onClick={onApply}
              disabled={disabled}
              className="min-h-11 px-3"
            >
              적용
            </Button>
          )}
        </span>
      )}
    </li>
  );
}

// 한꺼번에 적용하지 않는 제안 옆 안내 (unusable은 적용 버튼 없이 안내만)
const HOLD_TEXT: Record<SuggestionHold, string> = {
  edited: '직접 고친 칸이에요',
  dropsEdited: '직접 고친 후처리가 바뀌어요',
  unusable: '고른 재질에는 쓸 수 없어요',
};

// 선택지 칩: 고르면 파란 테두리 (item-conditions의 후처리 칩과 같은 모양)
const chipClassName =
  'inline-flex min-h-11 items-center rounded-button border border-input bg-background px-3.5 text-label transition-colors hover:bg-secondary aria-pressed:border-primary aria-pressed:bg-info-bg focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60';

/** 되물음 (와이어프레임 "답이 필요해요"). 선택지로 답하고, 선택지가 없는 물음은 직접 답한 뒤 다시 해석한다 */
function Asks({
  asks,
  quote,
  onPick,
  onAnswer,
  disabled,
}: Readonly<{
  asks: Ask[];
  quote: DraftQuote;
  onPick: (ask: Ask, choice: AskChoice) => void;
  /** 다시 해석. 회차 한도에 닿았으면 없다 */
  onAnswer?: (text: string) => Promise<boolean>;
  disabled: boolean;
}>) {
  const [answer, setAnswer] = useState('');
  const [answerError, setAnswerError] = useState<string | null>(null);
  const titleId = useId();

  const reask = () => {
    const text = answerText(asks, answer);
    if (!text) {
      setAnswerError('질문에 답해주세요');
      return;
    }
    // 고른 답과 직접 쓴 답을 합쳐 보내므로 합친 길이를 본다 (서버 한도와 같음)
    if (text.length > MAX_INTERPRET_TEXT) {
      setAnswerError('답을 더 짧게 써주세요');
      return;
    }
    setAnswerError(null);
    void onAnswer?.(text).then((sent) => {
      if (sent) setAnswer('');
    });
  };

  return (
    <section
      aria-labelledby={titleId}
      className="grid gap-3 rounded-card border border-border p-3"
    >
      <h3 id={titleId}>
        <Badge tone="warning" icon={null}>
          답이 필요해요
        </Badge>
      </h3>
      <ul className="grid gap-3">
        {asks.map((ask) => {
          const subject =
            ask.itemNo === null
              ? null
              : quote.items.find((i) => i.itemNo === ask.itemNo)?.file.name;
          return (
            <li key={ask.key} className="grid gap-2">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-label">
                <span>
                  {subject && (
                    <span className="font-semibold">{subject} · </span>
                  )}
                  {ask.message}
                </span>
                {ask.answer && (
                  <Badge tone="success" icon={null}>
                    답했어요
                  </Badge>
                )}
              </p>
              {ask.choices.length > 0 && (
                <div
                  role="group"
                  aria-label={`${subject ?? ''} ${ask.message}`.trim()}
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
          <Button
            onClick={reask}
            disabled={disabled}
            className="justify-self-start"
          >
            답하고 다시 제안 받기
          </Button>
        </>
      )}
    </section>
  );
}
