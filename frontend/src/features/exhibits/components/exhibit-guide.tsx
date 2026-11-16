'use client';

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type SubmitEvent,
} from 'react';
import { Mic } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Sentences } from '@/components/ui/sentences';
import { isApiError } from '@/lib/api';
import { fetchExhibit, type PublicExhibit } from '../api/exhibits-api';
import {
  useNumberSpeech,
  type SpeechFailure,
} from '../hooks/use-number-speech';
import { parseTypedNumber } from '../utils/exhibit-number';
import { ExhibitArtwork } from './exhibit-artwork';
import { ExhibitQuoteButton } from './exhibit-quote-button';

const NUMBER_ERROR = '1부터 9999까지 숫자를 입력해주세요.';
const SPEECH_MESSAGE: Record<SpeechFailure, string> = {
  // 한 글자 번호("삼")는 브라우저가 거의 받아 적지 못한다. "7번"처럼 말하면 잘 읽는다 (2026-11-16 녹음 비교)
  NOT_UNDERSTOOD: '‘7번’처럼 번호 뒤에 ‘번’을 붙여 말해주세요.',
  MIC_BLOCKED: '마이크를 쓸 수 없어요. 번호를 입력해주세요.',
  FAILED: '음성을 듣지 못했어요. 번호를 입력해주세요.',
};

type Lookup =
  | { status: 'idle' }
  | { status: 'loading'; number: number }
  | { status: 'ready'; exhibit: PublicExhibit }
  | { status: 'error'; message: string };

function lookupFailure(error: unknown, number: number): string {
  if (isApiError(error) && error.status === 404)
    return `${number}번 작품이 없어요. 번호를 다시 확인해주세요.`;
  if (isApiError(error) && error.status === 429)
    return '잠시 후 다시 시도해주세요.';
  return '작품을 불러오지 못했어요. 다시 시도해주세요.';
}

/** 화면 읽기 프로그램에 알릴 글 */
function statusText(lookup: Lookup): string {
  if (lookup.status === 'loading')
    return `${lookup.number}번 작품을 찾는 중이에요.`;
  if (lookup.status === 'ready')
    return `${lookup.exhibit.number}번 ${lookup.exhibit.title}`;
  return '';
}

/**
 * 작품 번호 음성 안내 (S15P31D110-313, docs/api.md 15장). 로그인 없이 쓴다.
 * 번호를 넣거나 말하면 설명을 보여 주고 녹음을 바로 재생한다. 재생은 `<audio>`로만 한다(재생 주소가 attachment라 링크로 열면 내려받기가 된다)
 * kiosk: 전시장 단말용(/exhibits/guide). 큰 말하기 버튼이 주 행동이고 숫자 칸 · 듣기는 그 아래에 작게 둔다
 */
export function ExhibitGuide({
  initialNumber,
  kiosk = false,
}: { initialNumber?: number; kiosk?: boolean } = {}) {
  const [text, setText] = useState(initialNumber ? String(initialNumber) : '');
  const [inputError, setInputError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lookup, setLookup] = useState<Lookup>(
    initialNumber === undefined
      ? { status: 'idle' }
      : { status: 'loading', number: initialNumber },
  );
  const [playBlocked, setPlayBlocked] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const request = useRef<AbortController | null>(null);
  // 만료된 재생 주소는 한 번만 새로 받는다 (5분 주소, docs/api.md 15장)
  const refreshed = useRef(false);

  const load = useCallback(async (number: number, refresh = false) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    refreshed.current = refresh;
    setNotice(null);
    setPlayBlocked(false);
    setLookup({ status: 'loading', number });
    try {
      const exhibit = await fetchExhibit(number, controller.signal);
      if (!controller.signal.aborted) setLookup({ status: 'ready', exhibit });
    } catch (error) {
      if (!controller.signal.aborted)
        setLookup({ status: 'error', message: lookupFailure(error, number) });
    }
  }, []);
  useEffect(() => {
    if (initialNumber !== undefined) {
      const controller = new AbortController();
      request.current = controller;
      void fetchExhibit(initialNumber, controller.signal).then(
        (exhibit) => {
          if (!controller.signal.aborted)
            setLookup({ status: 'ready', exhibit });
        },
        (error: unknown) => {
          if (!controller.signal.aborted)
            setLookup({
              status: 'error',
              message: lookupFailure(error, initialNumber),
            });
        },
      );
    }
    return () => request.current?.abort();
  }, [initialNumber]);

  const exhibit = lookup.status === 'ready' ? lookup.exhibit : null;
  useEffect(() => {
    if (!exhibit?.audioUrl) return;
    // 사파리 등은 누르지 않은 재생을 막는다 → 재생 버튼을 누르게 안내한다
    audio.current?.play().catch(() => setPlayBlocked(true));
  }, [exhibit]);

  const speech = useNumberSpeech({
    onNumber: (number) => {
      setText(String(number));
      setInputError(null);
      void load(number);
    },
    onFailure: (failure) => setNotice(SPEECH_MESSAGE[failure]),
  });

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const number = parseTypedNumber(text);
    if (number === null) {
      setInputError(NUMBER_ERROR);
      input.current?.focus();
      return;
    }
    setInputError(null);
    void load(number);
  };

  const numberField = (
    <Field
      label="작품 번호"
      // 단말형은 칸 이름을 화면 읽기에만 둬서 칸과 듣기 버튼의 위쪽을 맞춘다
      className={kiosk ? '*:data-[slot=label]:sr-only' : undefined}
      error={inputError}
    >
      <Input
        ref={input}
        inputMode="numeric"
        autoComplete="off"
        enterKeyHint="search"
        maxLength={4}
        placeholder={kiosk ? '번호 입력' : '예: 7'}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setInputError(null);
        }}
      />
    </Field>
  );
  const speechProps = {
    loading: speech.phase !== 'idle',
    loadingText: speech.phase === 'starting' ? '준비 중' : '듣는 중',
    onClick: () => {
      setNotice(null);
      speech.start();
    },
  };
  const listenButton = (
    <Button
      type="submit"
      variant={kiosk && speech.supported ? 'secondary' : 'primary'}
      loading={lookup.status === 'loading'}
      loadingText="찾는 중"
      className={!kiosk && !speech.supported ? 'col-span-2' : undefined}
    >
      듣기
    </Button>
  );

  return (
    <div className="mx-auto grid w-full gap-6 py-8 md:py-12">
      {kiosk ? (
        <>
          <div className="grid justify-items-center gap-5 text-center">
            <h1 className="text-page font-bold">
              {speech.supported ? '번호를 말해주세요' : '번호를 입력해주세요'}
            </h1>
            {speech.supported && (
              <>
                <Button
                  {...speechProps}
                  variant="primary"
                  className="size-36 flex-col rounded-full text-body"
                >
                  <Mic aria-hidden="true" className="size-12" />
                  말하기
                </Button>
                <p className="text-muted-foreground">
                  ‘7번’처럼 번호 뒤에 ‘번’을 붙여요.
                </p>
              </>
            )}
          </div>
          <form
            noValidate
            onSubmit={submit}
            className="mx-auto flex w-full max-w-sm items-start gap-2"
          >
            <div className="min-w-0 flex-1">{numberField}</div>
            {listenButton}
          </form>
        </>
      ) : (
        <>
          <div className="grid gap-2">
            <h1 className="text-page font-bold">작품 안내</h1>
            <p className="text-muted-foreground">
              작품 옆에 적힌 번호를 입력하거나 ‘7번’처럼 말해주세요.
            </p>
          </div>
          <form noValidate onSubmit={submit} className="grid gap-4">
            {numberField}
            <div className="grid grid-cols-2 gap-2 sm:flex sm:justify-end">
              {speech.supported && <Button {...speechProps}>말하기</Button>}
              {listenButton}
            </div>
          </form>
        </>
      )}
      {/* 처음부터 있는 영역에서 글만 바꿔야 읽는다 (docs/ui-rules.md 10.4) */}
      <p role="status" className="sr-only">
        {statusText(lookup)}
      </p>
      {notice && (
        <p
          role="alert"
          className="rounded-field bg-danger-bg px-4 py-3 text-label text-danger"
        >
          {notice}
        </p>
      )}
      {lookup.status === 'error' && (
        <p
          role="alert"
          className="rounded-field bg-danger-bg px-4 py-3 text-label text-danger"
        >
          {lookup.message}
        </p>
      )}
      {exhibit && (
        <section
          aria-labelledby="exhibit-title"
          className="grid gap-4 rounded-card border border-border bg-card p-6 max-sm:p-4"
        >
          <div className="grid gap-1">
            <p className="text-label text-muted-foreground">
              {exhibit.number}번
            </p>
            <h2 id="exhibit-title" className="text-section font-bold">
              {exhibit.title}
            </h2>
            <p className="text-label text-muted-foreground">
              {exhibit.artist ?? '작자 미상'}
            </p>
          </div>
          <ExhibitArtwork key={exhibit.number} exhibit={exhibit} />
          {exhibit.audioUrl ? (
            <>
              <audio
                ref={audio}
                controls
                src={exhibit.audioUrl}
                className="w-full"
                aria-label={`${exhibit.title} 음성 안내`}
                onPlay={() => setPlayBlocked(false)}
                onError={() => {
                  if (!refreshed.current) void load(exhibit.number, true);
                }}
              />
              {playBlocked && (
                <p className="text-label text-muted-foreground">
                  재생 버튼을 눌러 들어주세요.
                </p>
              )}
            </>
          ) : (
            <p className="text-label text-muted-foreground">
              음성 안내는 준비 중이에요. 설명을 읽어주세요.
            </p>
          )}
          <p className="text-body text-pretty">
            <Sentences text={exhibit.description} />
          </p>
          {exhibit.orderable ? (
            <ExhibitQuoteButton key={exhibit.number} number={exhibit.number} />
          ) : (
            <p className="text-label text-muted-foreground">
              이 작품은 현재 감상만 가능해요.
            </p>
          )}
        </section>
      )}
    </div>
  );
}
