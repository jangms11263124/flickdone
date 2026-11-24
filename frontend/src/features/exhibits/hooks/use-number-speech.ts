'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { parseSpokenNumber } from '../utils/exhibit-number';

// Web Speech API는 TypeScript dom 타입에 없어 쓰는 만큼만 적는다 (크롬·사파리는 webkit 접두어)
type RecognitionResultList = ArrayLike<ArrayLike<{ transcript: string }>>;
type Recognition = {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: { results: RecognitionResultList }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
  start: () => void;
  abort: () => void;
};
type RecognitionConstructor = new () => Recognition;

function recognitionConstructor(): RecognitionConstructor | null {
  if (typeof globalThis.window === 'undefined') return null;
  const scope = globalThis as unknown as Record<
    string,
    RecognitionConstructor | undefined
  >;
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null;
}

export type SpeechFailure = 'NOT_UNDERSTOOD' | 'MIC_BLOCKED' | 'FAILED';
/** idle → starting(마이크를 여는 중) → listening(말해도 됨) → idle */
export type SpeechPhase = 'idle' | 'starting' | 'listening';

const noop = () => () => {};

function failureOf(error: string): SpeechFailure {
  if (error === 'not-allowed' || error === 'service-not-allowed')
    return 'MIC_BLOCKED';
  return error === 'no-speech' ? 'NOT_UNDERSTOOD' : 'FAILED';
}

/**
 * 번호 말하기 (브라우저 음성 인식, ko-KR). 지원하지 않는 브라우저(파이어폭스 등)는 supported=false라 버튼을 숨긴다.
 * 인식한 후보 문장을 차례로 숫자로 바꿔 처음 읽힌 번호를 넘긴다.
 * 마이크가 열리기 전에 말하면 앞소리가 잘려 "삼"처럼 짧은 번호를 놓치므로, 열린 뒤(onstart)에야 listening이 된다
 */
export function useNumberSpeech(handlers: {
  onNumber: (value: number) => void;
  onFailure: (failure: SpeechFailure) => void;
}) {
  // 서버 렌더에서는 false, 브라우저에서 한 번 확인한다
  const supported = useSyncExternalStore(
    noop,
    () => recognitionConstructor() !== null,
    () => false,
  );
  const [phase, setPhase] = useState<SpeechPhase>('idle');
  const active = useRef<Recognition | null>(null);
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });
  useEffect(() => () => active.current?.abort(), []);

  const start = () => {
    const Constructor = recognitionConstructor();
    if (!Constructor || active.current) return;
    const recognition = new Constructor();
    recognition.lang = 'ko-KR';
    recognition.interimResults = false;
    recognition.maxAlternatives = 3;
    let settled = false;
    recognition.onresult = ({ results }) => {
      const alternatives = Array.from(results[0] ?? []);
      const value = alternatives
        .map(({ transcript }) => parseSpokenNumber(transcript))
        .find((parsed) => parsed !== null);
      settled = true;
      if (value === undefined) latest.current.onFailure('NOT_UNDERSTOOD');
      else latest.current.onNumber(value);
    };
    recognition.onerror = ({ error }) => {
      if (error === 'aborted') return;
      settled = true;
      latest.current.onFailure(failureOf(error));
    };
    recognition.onstart = () => setPhase('listening');
    recognition.onend = () => {
      active.current = null;
      setPhase('idle');
      // 아무 말도 듣지 못하고 끝난 경우(사파리는 오류 없이 끝나기도 한다)
      if (!settled) latest.current.onFailure('NOT_UNDERSTOOD');
    };
    active.current = recognition;
    setPhase('starting');
    try {
      recognition.start();
    } catch {
      active.current = null;
      setPhase('idle');
      latest.current.onFailure('FAILED');
    }
  };

  return { supported, phase, start };
}
