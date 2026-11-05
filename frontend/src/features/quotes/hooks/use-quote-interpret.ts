'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { isApiError } from '@/lib/api';
import {
  fetchQuote,
  interpretQuote,
  isDraftQuote,
  type DraftQuote,
  type InterpretResult,
} from '../api/quotes-api';
import { interpretErrorMessage, type AppliedChange } from '../utils/interpret';
import { readFilledVersion } from '../utils/filled-version';
import { interpretState } from '../utils/restore-interpretation';

/** 새로고침 전에 보낸 해석이 끝나기를 기다릴 때 견적을 다시 읽는 간격 */
export const INTERPRET_POLL_MS = 3000;
/**
 * 기다리는 가장 긴 시간. 서버는 20분 안에 시작한 회차만 진행 중으로 보므로(BE `INTERPRET_PENDING_MS`,
 * docs/api.md 5장 interpret `inProgress`), 그동안 끝났다는 응답을 못 받으면(다시 읽기가 계속 실패 등)
 * 기다리기를 멈추고 잠금을 푼다. 서버 값이 바뀌면 함께 바꾼다.
 * 다시 읽은 횟수로 센다. 화면이 숨겨져 읽지 않은 동안은 세지 않아, 돌아오면 먼저 다시 읽는다
 */
export const INTERPRET_WAIT_LIMIT_MS = 20 * 60_000;
const MAX_WAIT_POLLS = INTERPRET_WAIT_LIMIT_MS / INTERPRET_POLL_MS;

type Options = {
  /**
   * 화면이 불러온 견적. 이 화면에서 받은 결과가 없으면 조회 응답의 interpretation으로 회차 · 되물음을 되살린다
   * (docs/api.md 5장 interpret "새로고침 때 되살리기")
   */
  quote?: DraftQuote | null;
  /**
   * 견적을 다시 읽는다. 다른 곳에서 보낸 해석이 진행 중이면 끝날 때까지 INTERPRET_POLL_MS마다 부른다.
   * 실패해도 다음 읽기를 잡으므로 실패 안내는 reload가 한다
   */
  reload?: () => Promise<unknown>;
  /** 이 화면에서 결과를 받았다 */
  onResult?: (result: InterpretResult) => void;
};

/**
 * 제작 조건 화면(02)의 AI 해석 · 되물음 (F1-03 · F1-05, docs/api.md 5장 interpret).
 * - 해석은 한 번에 하나만 보낸다. 부를 때마다 서버 회차가 올라가므로 화면이 알아서 다시 부르지 않는다
 * - 화면을 열거나 새로고침하면 견적 조회 응답의 interpretation으로 회차 · 되물음을 되살린다(제안은 없다, restored).
 *   그 회차가 아직 진행 중이면 해석을 보내지 않고(409 INTERPRET_IN_PROGRESS) 견적을 다시 읽으며 기다린다.
 *   기다리는 동안도 interpreting이라 화면은 해석할 때처럼 조건 · 파일을 잠근다.
 *   INTERPRET_WAIT_LIMIT_MS가 지나도 끝나지 않으면 그 회차는 그만 기다리고 잠금을 푼다(오류 안내)
 * - 보낸 요청은 화면을 떠나도 끊지 않는다. 서버는 이미 회차를 셌고, 화면 상태가 남아 있으면(뒤로 가기) 결과를 그대로 보여 준다
 * - 제안은 저장하지 않고 들고만 있다. 적용은 화면이 품목 옵션 수정으로 한다
 * - 서버는 해석하면서 운영자 확인 여부(needsReview)를 저장하므로, 결과를 받으면 onResult로 화면의 견적 값에 맞추게 한다
 * - 해석하는 동안 화면은 조건 · 파일을 잠근다. 그사이 견적이 바뀌면 서버가 결과를 버리고(stale) 회차만 쓴다
 * - edited: 지금 보이는 결과를 받은 뒤 고객이 고친 칸. 이 칸의 제안은 보여 주지 않는다.
 *   새 결과를 받으면 비우고, 요청이 실패하면 보이던 결과의 기록을 그대로 둔다
 * - roundsLeft: 더 보낼 수 있는 회차. 한도(maxRounds)는 조회 응답의 interpretation에만 있어, 해석 기록 없이 연 화면은
 *   이 화면에서 처음 해석한 뒤 견적을 한 번 읽어 알아 둔다. 모르면 null (docs/screens.md 5장 49번)
 */
export function useQuoteInterpret(
  quoteNo: string,
  { quote = null, reload, onResult }: Options = {},
) {
  const router = useRouter();
  // 이 화면에서 받은 결과 (제안이 있다)
  const [received, setReceived] = useState<InterpretResult | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [edited, setEdited] = useState<ReadonlySet<string>>(new Set());
  // 지금 결과에서 마지막으로 바꾼 것 ("재질 · 수량을 바꿨어요" · 되돌리기)
  const [applied, setApplied] = useState<AppliedChange | null>(null);
  // 되물음 키 → 고른 선택지 이름
  const [chosen, setChosen] = useState<ReadonlyMap<string, string>>(new Map());
  // 기다리는 동안 견적을 다시 읽은 횟수. 읽기가 끝날 때마다 다음 읽기를 잡는다
  const [polls, setPolls] = useState(0);
  // 기다리기를 멈춘 진행 중 회차. 그 회차는 더 기다리지 않는다
  const [stoppedRound, setStoppedRound] = useState<number | null>(null);
  // 지금 기다리기를 시작할 때의 다시 읽은 횟수
  const waitStart = useRef<number | null>(null);
  const inFlight = useRef(false);
  // 해석한 뒤 따로 읽어 온 회차 한도. 한 화면에서 한 번만 읽는다 (서버 설정이라 자주 바뀌지 않는다)
  const [loadedMaxRounds, setLoadedMaxRounds] = useState<number | null>(null);
  const maxRoundsAsked = useRef(false);
  const maxRounds = quote?.interpretation?.maxRounds ?? loadedMaxRounds;
  const needMaxRounds = quote !== null && maxRounds === null;
  // 화면이 그릴 때마다 새 reload를 넘겨도 기다리는 간격이 처음부터 다시 시작되지 않게 마지막 것을 쓴다
  const reloadRef = useRef(reload);
  useEffect(() => {
    reloadRef.current = reload;
  }, [reload]);
  const canReload = reload !== undefined;

  // 견적이 그대로면 같은 결과를 준다 (결과로 effect를 거는 화면이 그릴 때마다 다시 돌지 않게).
  // 화면이 해석 결과를 채워 바뀐 판은 이 탭에 적어 두어, 되살릴 때 '해석 뒤 견적이 바뀜'으로 치지 않는다
  const state = useMemo(
    () =>
      interpretState(
        quote,
        received,
        quote ? readFilledVersion(quote.quoteNo) : null,
      ),
    [quote, received],
  );
  // 내가 보낸 해석을 기다리는 중이면 그 응답을 기다린다 (그사이 읽은 조회 응답은 진행 중으로 보인다)
  const savedRound = quote?.interpretation?.round ?? null;
  const waiting = state.waiting && !sending && stoppedRound !== savedRound;

  useEffect(() => {
    if (!waiting || !canReload) {
      waitStart.current = null;
      return;
    }
    waitStart.current ??= polls;
    const tried = polls - waitStart.current;
    // 숨겨진 화면(Activity)에서는 effect가 정리되어 멈추고, 다시 보이면 이어서 읽는다
    const timer = setTimeout(() => {
      if (tried >= MAX_WAIT_POLLS) {
        setStoppedRound(savedRound);
        setError(interpretErrorMessage(null));
        return;
      }
      const next = () => setPolls((count) => count + 1);
      void reloadRef.current?.().then(next, next);
    }, INTERPRET_POLL_MS);
    return () => clearTimeout(timer);
  }, [waiting, canReload, polls, savedRound]);

  /**
   * 해석을 요청한다. 받은 결과를 돌려주고, 실패하거나 보내는 중 · 기다리는 중이면 null (409 INTERPRET_IN_PROGRESS를 미리 막음).
   * 결과에 제안이 없을 수도 있다(stale · manualInputRequired)
   */
  const request = useCallback(
    async (text: string): Promise<InterpretResult | null> => {
      if (inFlight.current || waiting) return null;
      inFlight.current = true;
      setSending(true);
      setError(null);
      try {
        const next = await interpretQuote(quoteNo, text);
        setReceived(next);
        setEdited(new Set());
        setApplied(null);
        setChosen(new Map());
        onResult?.(next);
        if (needMaxRounds && !maxRoundsAsked.current) {
          maxRoundsAsked.current = true;
          // 못 읽으면 회차 안내 없이 두고, 한도에 닿으면 서버 응답(roundLimitReached)으로 막는다
          fetchQuote(quoteNo).then(
            (loaded) => {
              // 견적을 이미 받았으면 화면이 견적서로 옮기므로 한도는 쓰지 않는다
              if (isDraftQuote(loaded))
                setLoadedMaxRounds(loaded.interpretation?.maxRounds ?? null);
            },
            () => undefined,
          );
        }
        return next;
      } catch (err) {
        if (isApiError(err, 'QUOTE_NOT_EDITABLE')) {
          router.replace(`/quotes/${encodeURIComponent(quoteNo)}`);
        }
        // 다른 곳에서 보낸 해석이 진행 중이면 견적을 다시 읽어 끝나기를 기다린다 (기다리기를 멈췄던 회차도 다시)
        if (isApiError(err, 'INTERPRET_IN_PROGRESS') && reload) {
          setStoppedRound(null);
          void reload().catch(() => undefined);
          return null;
        }
        setError(interpretErrorMessage(err));
        return null;
      } finally {
        inFlight.current = false;
        setSending(false);
      }
    },
    [needMaxRounds, onResult, quoteNo, reload, router, waiting],
  );

  /** 고객이 칸을 고쳤다 (제안대로 바꾸기 · 되돌리기는 고친 칸이 아니다) */
  const markEdited = useCallback((keys: string[]) => {
    if (keys.length === 0) return;
    setEdited((prev) => new Set([...prev, ...keys]));
  }, []);

  /** 제안대로 바꿨다. 되돌리면 null로 비운다 */
  const markApplied = useCallback(
    (change: AppliedChange | null) => setApplied(change),
    [],
  );

  const choose = useCallback((askKey: string, label: string) => {
    setChosen((prev) => new Map(prev).set(askKey, label));
  }, []);

  // 마지막 회차는 보이는 결과의 회차 (실패 · 포기한 회차도 센다). 해석 전이면 0회차
  const lastRound = state.result?.round ?? quote?.interpretation?.round ?? 0;
  const roundsLeft =
    maxRounds === null ? null : Math.max(0, maxRounds - lastRound);

  return {
    result: state.result,
    restored: state.restored,
    roundsLeft,
    /** 회차 한도에 닿아 더 보내도 서버가 AI를 부르지 않는다 */
    limitReached: state.result?.roundLimitReached === true || roundsLeft === 0,
    /** 해석을 보내 응답을 기다리거나, 다른 곳에서 보낸 해석이 끝나기를 기다리는 중 */
    interpreting: sending || waiting,
    error,
    edited,
    applied,
    chosen,
    request,
    markEdited,
    markApplied,
    choose,
  };
}

export type QuoteInterpret = ReturnType<typeof useQuoteInterpret>;
