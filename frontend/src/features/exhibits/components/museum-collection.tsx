'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { fetchPublicExhibits, type PublicExhibits } from '../api/exhibits-api';
import { ExhibitImage } from './exhibit-image';

type Collection =
  | { status: 'loading' }
  | { status: 'ready'; items: PublicExhibits['items'] }
  | { status: 'error' };

export function MuseumCollection() {
  const [state, setState] = useState<Collection>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const refreshedImages = useRef(new Set<number>());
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
      <p
        role="status"
        className={
          state.status === 'loading' ? 'py-8 text-muted-foreground' : 'sr-only'
        }
      >
        {state.status === 'loading'
          ? '작품을 불러오고 있어요.'
          : state.status === 'ready'
            ? `${state.items.length}개의 작품`
            : ''}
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
                  href={`/exhibits/${item.number}`}
                  className="group grid h-full gap-4 rounded-card border border-transparent p-2 text-foreground transition-colors hover:border-border focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary"
                >
                  <ExhibitImage
                    key={attempt}
                    url={item.imageUrl}
                    title={item.title}
                    onError={() => {
                      if (refreshedImages.current.has(item.number)) return;
                      refreshedImages.current.add(item.number);
                      setAttempt((value) => value + 1);
                    }}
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
                        {item.orderable
                          ? '감상하고 제작 견적 받기'
                          : '작품 감상하기'}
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
