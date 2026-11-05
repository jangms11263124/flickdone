'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { Finish, Material } from '../api/catalog-api';
import {
  fetchQuote,
  isDraftQuote,
  type DraftQuote,
  type InterpretResult,
  type ItemOptionsPatch,
} from '../api/quotes-api';
import { editedSince, pastReply, type PastReply } from '../utils/chat-reply';
import { tomorrow } from '../utils/due-date';
import { writeFilledVersion } from '../utils/filled-version';
import {
  MAX_INTERPRET_TEXT,
  answerText,
  applyPlan,
  appliedChange,
  buildAsks,
  interpretNotice,
  isStillApplied,
  listSuggestions,
} from '../utils/interpret';
import type { QuoteInterpret } from './use-quote-interpret';

type Catalog = { materials: Material[]; finishes: Finish[] };

/** 이 화면에서 오간 대화 한 줄: 고객이 보낸 글이거나, 다음 글을 보내며 남긴 지난 AI 답 */
export type ChatEntry =
  | { key: number; kind: 'customer'; text: string }
  | { key: number; kind: 'reply'; reply: PastReply };

/** 지난 답으로 남겨 더는 지금 답으로 보이지 않는 결과 */
type Frozen = { result: InterpretResult; restored: boolean };

/**
 * 보낼 수 있게 되면 보낼 글. 번호가 답을 받은 번호보다 크면 아직 기다리는 글이다.
 * since는 글을 쓸 때의 견적: 기다리는 동안 고객이 고친 칸은 받은 제안으로 덮지 않는다
 */
type Queued = { id: number; text: string; since: DraftQuote };

/** 첫 화면 글의 대기 번호. 고객이 보낸 글은 그다음부터 */
const SEED_ID = 1;

type Options = {
  ai: QuoteInterpret;
  quote: DraftQuote | null;
  catalog: Catalog | null;
  /**
   * 지금 해석을 보낼 수 있다: 파일 올리기 · 분석 · 저장 · 재질 목록 불러오기가 끝났고 화면이 잠기지 않았다.
   * 아니면 보낸 글을 들고 있다가 보낼 수 있게 되면 보낸다 (해석 중에 판이 바뀌면 결과가 버려진다, docs/screens.md 5장 22번)
   */
  ready: boolean;
  /** 조건을 저장하는 중. 채운 저장이 끝난 판을 적어 두려고 본다 */
  saving: boolean;
  /** 아래 바가 운영자 확인 안내를 보이는 중이면 대화에서는 같은 안내를 숨긴다 */
  reviewShown: boolean;
  /** AI가 채운 조건을 저장한다 */
  onUpdateItem: (itemNo: number, patch: ItemOptionsPatch) => void;
  onDueDateChange: (date: string) => void;
};

/**
 * 02 제작 조건 화면의 AI 대화 (와이어프레임 v1.1, docs/screens.md 5장 46번).
 * - 입력창에 쓴 글은 모두 조건 해석(interpret)으로 보낸다. 받은 제안은 바로 채우고(고객이 되돌릴 수 있음), 되물음은 대화에 남긴다.
 *   글을 쓴 뒤 보내기 전까지(분석을 기다리는 동안) 고객이 고친 칸은 채우지 않는다
 * - 첫 화면에서 쓴 글(requestText)은 해석한 적이 없을 때만 파일 분석이 끝나면 한 번 보낸다.
 *   해석하면 견적에 회차가 남아 새로고침해도 다시 보내지 않는다 (docs/screens.md 5장 37번)
 * - 채운 저장이 끝나면 서버의 지금 판을 읽어 이 탭에 적어, 새로고침 때 마지막 질문을 숨기지 않게 한다 (filled-version)
 * - 다음 글을 보내면 지금 답은 글로만 남기고(누르는 것 없음), 새 답만 고를 수 있다. 대화는 화면에 있는 동안만 남는다
 * - 되물음에 고른 답은 다음 글 앞에 줄마다 붙여 보낸다 (docs/screens.md 5장 21번)
 */
export function useConditionsChat({
  ai,
  quote,
  catalog,
  ready,
  saving,
  reviewShown,
  onUpdateItem,
  onDueDateChange,
}: Options) {
  const [entries, setEntries] = useState<ChatEntry[]>([]);
  const [queue, setQueue] = useState<Queued | null>(null);
  // 답을 받은(또는 보내지 못한) 글의 번호
  const [doneId, setDoneId] = useState(0);
  // 보낸 글의 번호. effect가 다시 돌아도(StrictMode 등) 같은 글을 두 번 보내지 않는다
  const sentId = useRef(0);
  const queueId = useRef(SEED_ID);
  const entryKey = useRef(0);
  // 바로 채운 회차. 그 저장이 끝나면 판을 적는다
  const fillRound = useRef<number | null>(null);
  // 마지막으로 쓴 고객 글 (이 화면에서). 제작 조건 탭 '원문'
  const [lastText, setLastText] = useState<string | null>(null);
  // 보내지 못한 글(답을 받지 못함). 다시 보내기는 이 글을 그대로 보낸다
  const [failedText, setFailedText] = useState<string | null>(null);
  const [frozen, setFrozen] = useState<Frozen | null>(null);
  // 견적을 처음 받았을 때 한 번만 정한다: 새로고침 뒤 대화 맨 위에 지금 조건을 보일지
  const [start, setStart] = useState<{ restored: boolean } | null>(null);

  if (start === null && quote) {
    setStart({ restored: quote.interpretation !== null });
    const opening = quote.requestText?.trim();
    if (opening && quote.interpretation === null) {
      setQueue({ id: SEED_ID, text: opening, since: quote });
    }
  }
  const pending = queue !== null && queue.id > doneId ? queue.text : null;

  const materials = catalog?.materials ?? [];
  // 지난 답으로 남긴 결과는 지금 답으로 보이지 않는다. 되살린 결과는 견적이 바뀔 때마다 새로 만들어져 회차로 비교한다
  const result =
    ai.result &&
    frozen &&
    frozen.restored === ai.restored &&
    (ai.restored
      ? frozen.result.round === ai.result.round
      : frozen.result === ai.result)
      ? null
      : ai.result;
  const asks =
    result && quote ? buildAsks(result, quote, materials, ai.chosen) : [];
  const notice = result
    ? interpretNotice(result, { reviewShown, canResend: !ai.limitReached })
    : null;
  // 바꾼 값이 그대로일 때만 '채웠어요' · 되돌리기를 보인다 (저장이 실패해 되돌아갔거나 그 뒤에 고쳤으면 숨김)
  const applied =
    result &&
    quote &&
    ai.applied &&
    !ai.restored &&
    isStillApplied(ai.applied, quote)
      ? ai.applied
      : null;
  const suggestions =
    result && quote && !ai.restored
      ? listSuggestions(result, quote, {
          edited: ai.edited,
          materials,
          minDueDate: tomorrow(),
        })
      : [];

  /**
   * 받은 결과의 제안 중 쓸 수 있는 것을 바로 채운다. 해석하는 동안은 화면이 잠겨 보낼 때의 견적 값이 그대로다.
   * edited: 글을 쓴 뒤 보내기 전까지 고객이 고친 칸 (채우지 않는다)
   */
  const fill = (
    next: InterpretResult,
    base: DraftQuote,
    edited: ReadonlySet<string>,
  ) => {
    const usable = listSuggestions(next, base, {
      edited,
      materials,
      minDueDate: tomorrow(),
    }).filter((s) => s.usable);
    if (usable.length === 0) return;
    const plan = applyPlan(usable, base, materials);
    fillRound.current = next.round;
    for (const { itemNo, patch } of plan.items) onUpdateItem(itemNo, patch);
    if (plan.dueDate) onDueDateChange(plan.dueDate);
    ai.markApplied(appliedChange(plan, base));
  };

  const sendNow = useEffectEvent((queued: Queued) => {
    const base = quote;
    if (!base) return;
    sentId.current = queued.id;
    const edited = editedSince(queued.since, base);
    void ai.request(queued.text).then((next) => {
      setDoneId(queued.id);
      // 보내지 못했으면(오류 · 다른 곳에서 보낸 해석이 먼저) 같은 글을 다시 보낼 수 있게 남긴다
      setFailedText(next ? null : queued.text);
      if (next) fill(next, base, edited);
    });
  });
  // 해석은 한 번에 하나만 (보내는 중 · 다른 곳에서 보낸 해석을 기다리는 중이면 끝난 뒤에)
  const canSend = ready && !ai.interpreting;
  useEffect(() => {
    if (queue && queue.id > sentId.current && canSend) sendNow(queue);
  }, [queue, canSend]);

  // 채운 저장이 모두 끝나면 서버의 지금 판을 읽어 적어 둔다 (새로고침 때 마지막 질문을 숨기지 않게).
  // 품목 · 수령일 저장은 따로 나가 응답이 서버가 처리한 순서와 다르게 올 수 있어, 화면의 판(마지막에 도착한 응답의 판)은
  // 최신이 아닐 수 있다. 판은 수정 시각 + 해시라 화면이 앞뒤를 가릴 수 없어 다시 읽는다.
  // 읽기를 받을 때까지 고객이 고친 칸이 있으면 그 판은 AI가 채운 판이 아니라 적지 않는다(새로고침 때 질문이 숨는다)
  const editedAfterFill = ai.edited.size > 0;
  const editedRef = useRef(editedAfterFill);
  // 마지막으로 보낸 판 읽기. 늦게 온 앞 읽기가 다음 회차의 기록을 덮지 않게 한다
  const versionRead = useRef(0);
  useEffect(() => {
    editedRef.current = editedAfterFill;
  }, [editedAfterFill]);
  useEffect(() => {
    if (fillRound.current === null || saving || !quote) return;
    const round = fillRound.current;
    fillRound.current = null;
    versionRead.current += 1;
    const read = versionRead.current;
    if (editedAfterFill) return;
    const { quoteNo } = quote;
    // 못 읽으면 적지 않는다 (새로고침 때 질문만 숨는다)
    fetchQuote(quoteNo).then(
      (loaded) => {
        if (read !== versionRead.current || editedRef.current) return;
        if (!isDraftQuote(loaded)) return;
        writeFilledVersion(quoteNo, { round, baseVersion: loaded.baseVersion });
      },
      () => undefined,
    );
  }, [saving, quote, editedAfterFill]);

  const enqueue = (text: string, since: DraftQuote) => {
    queueId.current += 1;
    setQueue({ id: queueId.current, text, since });
    setFailedText(null);
  };

  /** 고객이 쓴 글을 보낸다. 지금 답은 지난 답으로 남기고, 고른 답이 있으면 글 앞에 붙인다 */
  const send = (text: string) => {
    if (!quote) return;
    const past =
      pending === null
        ? pastReply({
            error: ai.error,
            notice: notice?.title ?? null,
            applied,
            suggestions,
            asks,
            catalog,
            quote,
            result,
            restored: ai.restored,
          })
        : null;
    entryKey.current += 2;
    const key = entryKey.current;
    setEntries((prev) => [
      ...prev,
      ...(past ? [{ key: key - 1, kind: 'reply' as const, reply: past }] : []),
      { key, kind: 'customer', text },
    ]);
    if (result) setFrozen({ result, restored: ai.restored });
    setLastText(text);
    // 분석을 기다리는 동안 더 보낸 글은 이어 붙이고, 처음 글을 쓸 때부터 고친 칸을 지킨다. 너무 길면 마지막 글만 보낸다.
    // 보내는 중에는 입력창이 보내지 않아, 이미 보낸 글에 이어 붙는 일은 없다
    const waiting = pending !== null && queue !== null;
    const joined = waiting ? `${pending}\n${text}` : answerText(asks, text);
    enqueue(
      joined.length > MAX_INTERPRET_TEXT ? text : joined,
      waiting ? queue.since : quote,
    );
  };

  /** 보내지 못한 글을 그대로 다시 보낸다 */
  const resend = () => {
    if (failedText !== null && quote) enqueue(failedText, quote);
  };

  return {
    entries,
    /** 보낼 수 있게 되기를 기다리는 글 */
    pending,
    /** 마지막으로 쓴 고객 글 (이 화면에서). 제작 조건 탭 '원문'에 쓴다 */
    lastText,
    /** 보내지 못한 글이 있다 (다시 보내기) */
    failed: failedText !== null,
    /** 화면을 열 때 이미 해석한 회차가 있었다 (새로고침 · 다시 열기). 대화 맨 위에 지금 조건을 보인다 */
    restoredAtStart: start?.restored ?? false,
    /** 지금 답: 결과 · 안내 · 채운 것 · 남은 제안 · 되물음 */
    result,
    notice,
    applied,
    suggestions,
    asks,
    send,
    resend,
  };
}

export type ConditionsChat = ReturnType<typeof useConditionsChat>;
