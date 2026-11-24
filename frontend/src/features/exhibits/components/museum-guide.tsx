'use client';

import { Play } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import { isApiError } from '@/lib/api';
import { fetchExhibit, type PublicExhibit } from '../api/exhibits-api';
import { cameFromCollection } from '../utils/museum-visit';
import { ExhibitArtwork } from './exhibit-artwork';
import { ExhibitQrCard } from './exhibit-qr-card';

type Lookup =
  | { status: 'loading'; number: number }
  | { status: 'ready'; exhibit: PublicExhibit }
  | { status: 'error'; message: string };

function lookupFailure(error: unknown): string {
  if (isApiError(error) && error.status === 404)
    return '이 작품을 찾을 수 없어요. 작품 목록에서 다시 골라주세요.';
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
 * 촉각 미술관에서 선택한 작품의 상세 감상 (S15P31D110-416, docs/api.md 15장). 로그인 없이 쓴다.
 * 목록에서 선택한 작품의 설명을 보여 주고 녹음을 재생한다. 재생은 `<audio>`로만 한다(재생 주소가 attachment라 링크로 열면 내려받기가 된다).
 * 음성은 QR로 주소를 바로 연 작품만 저절로 틀고, 목록에서 고른 작품은 플레이어를 눌러 듣는다 (5차 QA).
 * 미술관에서는 견적을 받지 않는다(감상 전용, 5차 QA)
 */
export function MuseumGuide({
  initialNumber,
}: Readonly<{ initialNumber: number }>) {
  const [lookup, setLookup] = useState<Lookup>({
    status: 'loading',
    number: initialNumber,
  });
  const [playBlocked, setPlayBlocked] = useState(false);
  const [playFailed, setPlayFailed] = useState(false);
  const audio = useRef<HTMLAudioElement>(null);
  const request = useRef<AbortController | null>(null);
  // 만료된 재생 주소는 한 번만 새로 받는다 (5분 주소, docs/api.md 15장)
  const refreshed = useRef(false);

  const load = useCallback(async (number: number, refresh = false) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    refreshed.current = refresh;
    setPlayBlocked(false);
    setPlayFailed(false);
    setLookup({ status: 'loading', number });
    try {
      const exhibit = await fetchExhibit(number, controller.signal);
      if (!controller.signal.aborted) setLookup({ status: 'ready', exhibit });
    } catch (error) {
      if (!controller.signal.aborted)
        setLookup({ status: 'error', message: lookupFailure(error) });
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    void fetchExhibit(initialNumber, controller.signal).then(
      (exhibit) => {
        if (!controller.signal.aborted) setLookup({ status: 'ready', exhibit });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setLookup({ status: 'error', message: lookupFailure(error) });
      },
    );
    return () => request.current?.abort();
  }, [initialNumber]);

  const exhibit = lookup.status === 'ready' ? lookup.exhibit : null;
  useEffect(() => {
    const player = audio.current;
    if (!exhibit?.audioUrl || !player) return;
    // 목록에서 고른 작품은 저절로 틀지 않는다. 뒤로 가기 등으로 다시 보일 때도 이 효과가 다시 돌아 같은 기준을 쓴다
    if (!cameFromCollection(exhibit.number)) {
      // QR로 막 연 화면은 누른 적이 없어 휴대폰 브라우저가 소리 재생을 막는다 → 화면 전체 덮개를 한 번 눌러 듣게 한다
      // 파일 오류(NotSupportedError) 등은 눌러도 재생되지 않으므로 덮개를 띄우지 않고 onError가 안내한다
      player.play().catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'NotAllowedError')
          setPlayBlocked(true);
      });
    }
    // 다른 화면으로 가면(화면을 숨겨 두는 경우 포함) 소리를 멈춘다
    return () => player.pause();
  }, [exhibit]);
  const showPlayFailure = () => {
    setPlayBlocked(false);
    setPlayFailed(true);
  };
  const playButton = useRef<HTMLButtonElement>(null);
  // 화면 읽기 사용자가 바로 두 번 탭해 들을 수 있게 버튼으로 포커스를 옮긴다
  useEffect(() => {
    if (playBlocked) playButton.current?.focus();
  }, [playBlocked]);
  const playNow = () => {
    // 덮개는 성공해도 실패해도 사라지므로 포커스를 플레이어로 옮긴다 (docs/ui-rules.md 포커스)
    audio.current
      ?.play()
      .catch(showPlayFailure)
      .finally(() => audio.current?.focus());
  };

  return (
    <div className="mx-auto grid w-full gap-6 py-8 md:py-12">
      <h1 className="text-page font-bold">작품 감상</h1>
      {/* 처음부터 있는 영역에서 글만 바꿔야 읽는다 (docs/ui-rules.md 10.4) */}
      <p // NOSONAR: 시각장애 관람객용 VoiceOver(iOS Safari)에서 <output>이 role=status와 다르게 읽힐 수 있어 검증된 role=status 유지
        role="status"
        className="sr-only"
      >
        {statusText(lookup)}
      </p>
      {playBlocked && exhibit && (
        // 화면 전체가 누를 곳: 어디를 눌러도 그 자리에서 play()를 불러야 아이폰도 허용한다
        <button
          ref={playButton}
          type="button"
          className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-6 bg-primary p-8 text-center text-primary-foreground focus-visible:outline-4 focus-visible:-outline-offset-8 focus-visible:outline-primary-foreground"
          onClick={playNow}
        >
          <Play aria-hidden="true" className="size-24" />
          <span className="text-page font-bold text-balance">
            {exhibit.title}
          </span>{' '}
          <span className="text-section">화면을 눌러 음성 안내 듣기</span>
        </button>
      )}
      {lookup.status === 'error' && (
        <div className="grid justify-items-start gap-3">
          <p
            role="alert"
            className="rounded-field bg-danger-bg px-4 py-3 text-label text-danger"
          >
            {lookup.message}
          </p>
          <Button
            onClick={() => {
              load(initialNumber);
            }}
          >
            다시 불러오기
          </Button>
        </div>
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
              <audio // NOSONAR: 자막 파일이 없다. 같은 내용은 화면의 설명 본문으로 제공한다
                ref={audio}
                controls
                src={exhibit.audioUrl}
                className="w-full"
                aria-label={`${exhibit.title} 음성 안내`}
                onPlay={() => setPlayBlocked(false)}
                onError={() => {
                  if (refreshed.current) showPlayFailure();
                  else load(exhibit.number, true);
                }}
              />
              {playFailed && (
                <p role="alert" className="text-label text-danger">
                  음성 안내를 재생하지 못했어요. 설명을 읽어주세요.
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
          <ExhibitQrCard
            number={exhibit.number}
            title={exhibit.title}
            artist={exhibit.artist}
          />
        </section>
      )}
    </div>
  );
}
