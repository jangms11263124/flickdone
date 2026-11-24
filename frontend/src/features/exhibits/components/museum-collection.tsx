'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  fetchExhibit,
  fetchPublicExhibits,
  type PublicExhibits,
} from '../api/exhibits-api';
import { markCollectionVisit } from '../utils/museum-visit';
import { ExhibitImage } from './exhibit-image';

type Collection =
  | { status: 'loading' }
  | { status: 'ready'; items: PublicExhibits['items'] }
  | { status: 'error' };

/** 상태 영역에 읽어 줄 한 줄: 불러오는 중 · 작품 수, 오류는 경고 문구가 따로 알린다 */
function collectionStatus(state: Collection): string {
  if (state.status === 'loading') return '작품을 불러오고 있어요.';
  if (state.status === 'ready') return `${state.items.length}개의 작품`;
  return '';
}

export function MuseumCollection() {
  const [state, setState] = useState<Collection>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const refreshedImages = useRef(new Set<number>());
  const imageRequests = useRef(new Map<number, AbortController>());
  useEffect(() => {
    const requests = imageRequests.current;
    return () => requests.forEach((controller) => controller.abort());
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void fetchPublicExhibits(controller.signal).then(
      ({ items }) => {
        if (!controller.signal.aborted) setState({ status: 'ready', items });
      },
      () => {
        if (!controller.signal.aborted) setState({ status: 'error' });
      },
    );
    return () => controller.abort();
  }, [attempt]);

  function retry() {
    setState({ status: 'loading' });
    setAttempt((value) => value + 1);
  }

  async function refreshImage(number: number) {
    if (refreshedImages.current.has(number)) return;
    refreshedImages.current.add(number);
    const controller = new AbortController();
    imageRequests.current.set(number, controller);
    try {
      const fresh = await fetchExhibit(number, controller.signal);
      if (controller.signal.aborted) return;
      setState((current) =>
        current.status === 'ready'
          ? {
              ...current,
              items: current.items.map((item) =>
                item.number === number
                  ? { ...item, imageUrl: fresh.imageUrl }
                  : item,
              ),
            }
          : current,
      );
    } catch {
      // 사진 갱신 실패로 목록을 지우지 않고 해당 사진의 실패 안내만 유지한다.
    } finally {
      imageRequests.current.delete(number);
    }
  }

  return (
    <section
      id="collection"
      aria-labelledby="collection-title"
      className="scroll-mt-8 py-12 md:py-20"
    >
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div className="grid gap-2">
          <p className="text-caption tracking-widest text-muted-foreground">
            THE COLLECTION
          </p>
          <h2 id="collection-title" className="text-page font-bold">
            촉각으로 만나는 작품
          </h2>
        </div>
        <p className="text-label text-muted-foreground">
          마음에 닿는 작품을 골라 원화와 촉각 모델을 감상해보세요.
        </p>
      </div>
      <p // NOSONAR: 시각장애 관람객용 VoiceOver(iOS Safari)에서 <output>이 role=status와 다르게 읽힐 수 있어 검증된 role=status 유지
        role="status"
        className={
          state.status === 'loading' ? 'py-8 text-muted-foreground' : 'sr-only'
        }
      >
        {collectionStatus(state)}
      </p>
      {state.status === 'error' && (
        <div className="grid justify-items-start gap-4 py-8">
          <p role="alert" className="text-danger">
            작품 목록을 불러오지 못했어요.
          </p>
          <Button variant="primary" onClick={retry}>
            다시 불러오기
          </Button>
        </div>
      )}
      {state.status === 'ready' &&
        (state.items.length === 0 ? (
          <p className="rounded-card border border-border bg-card p-8 text-muted-foreground">
            전시할 작품을 준비 중이에요. 곧 새로운 감상으로 찾아올게요.
          </p>
        ) : (
          <ul className="grid gap-x-6 gap-y-10 sm:grid-cols-2 lg:grid-cols-3">
            {state.items.map((item) => (
              <li key={item.number}>
                <Link
                  href={`/tactilemuseum/${item.number}`}
                  // 목록에서 고른 작품은 음성을 저절로 틀지 않는다(QR로 연 작품만 튼다, 5차 QA)
                  onClick={() => markCollectionVisit(item.number)}
                  className="group grid h-full gap-4 rounded-card border border-transparent p-2 text-foreground transition-colors hover:border-border focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary"
                >
                  <ExhibitImage
                    key={item.imageUrl}
                    url={item.imageUrl}
                    title={item.title}
                    onError={() => void refreshImage(item.number)}
                  />
                  <div className="flex items-start justify-between gap-3 px-1">
                    <div className="grid min-w-0 gap-2">
                      <p className="text-caption text-muted-foreground">
                        {String(item.number).padStart(2, '0')} ·{' '}
                        {item.artist ?? '작자 미상'}
                      </p>
                      <h3 className="text-title font-bold break-words">
                        {item.title}
                      </h3>
                      <p className="text-label text-muted-foreground">
                        작품 감상하기
                      </p>
                    </div>
                    <ArrowUpRight
                      aria-hidden="true"
                      className="mt-1 size-5 shrink-0 text-primary"
                    />
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        ))}
    </section>
  );
}
