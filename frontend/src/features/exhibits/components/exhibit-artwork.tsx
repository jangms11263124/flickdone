'use client';

import dynamic from 'next/dynamic';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { fetchExhibit, type PublicExhibit } from '../api/exhibits-api';
import { ExhibitImage } from './exhibit-image';
import { ExhibitDonationDialog } from './exhibit-donation-dialog';

const ModelViewer = dynamic(
  () =>
    import('@/features/model-viewer/components/model-viewer').then(
      (m) => m.ModelViewer,
    ),
  {
    ssr: false,
    loading: () => <p role="status">3D 감상을 준비하고 있어요.</p>,
  },
);

/** 원화와 출력용 촉각 모델을 같은 자리에서 감상한다. 모델은 선택한 뒤에만 불러온다. */
export function ExhibitArtwork({ exhibit }: { exhibit: PublicExhibit }) {
  const [view, setView] = useState<'original' | 'model'>('original');
  const [current, setCurrent] = useState(exhibit);
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const automaticRefresh = useRef(new Set<string>());
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function refresh(automatic?: 'image' | 'model') {
    if (
      request.current ||
      (automatic && automaticRefresh.current.has(automatic))
    )
      return;
    if (automatic) automaticRefresh.current.add(automatic);
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError(null);
    try {
      const fresh = await fetchExhibit(exhibit.number, controller.signal);
      if (!controller.signal.aborted) {
        setCurrent(fresh);
        setRevision((value) => value + 1);
      }
    } catch {
      if (!controller.signal.aborted) {
        // 숨기거나 권리를 취소한 작품의 이전 URL은 다시 노출하지 않는다.
        setCurrent((value) => ({
          ...value,
          imageUrl: null,
          modelUrl: null,
          modelFormat: null,
        }));
        setError('작품 자료를 불러오지 못했어요. 다시 시도해주세요.');
      }
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setPending(false);
      }
    }
  }

  return (
    <div className="grid min-w-0 gap-4">
      <div
        role="group"
        aria-label="작품 감상 방식"
        className="flex flex-wrap gap-2"
      >
        <Button
          aria-pressed={view === 'original'}
          variant={view === 'original' ? 'soft' : 'secondary'}
          onClick={() => setView('original')}
        >
          원화 보기
        </Button>
        <Button
          aria-pressed={view === 'model'}
          variant={view === 'model' ? 'soft' : 'secondary'}
          onClick={() => setView('model')}
        >
          촉각 모델 보기
        </Button>
      </div>
      {view === 'original' ? (
        <ExhibitImage
          key={`image:${revision}`}
          url={current.imageUrl}
          title={current.title}
          onError={() => void refresh('image')}
        />
      ) : current.modelUrl && current.modelFormat ? (
        <div className="min-w-0">
          <ModelViewer
            key={`model:${revision}`}
            model={{
              key: `exhibit:${current.number}:${revision}`,
              url: current.modelUrl,
              format: current.modelFormat === 'OBJ' ? 'obj' : 'stl',
              label: `${current.title} 촉각 모델`,
            }}
            showDimensions={false}
            sourceUnitMm={1}
            onLoadError={(_, reason) => {
              if (reason === 'URL_REJECTED') void refresh('model');
            }}
            onRetry={() => void refresh()}
          />
          <p className="mt-3 text-caption text-muted-foreground">
            모델을 회전하거나 확대해 표면의 높낮이를 살펴보세요. 실제 촉감과
            색상은 화면과 다를 수 있어요.
          </p>
        </div>
      ) : (
        <p className="grid aspect-[4/3] place-content-center rounded-stage bg-stage px-6 text-center text-muted-foreground">
          공개된 촉각 모델이 아직 없어요. 원화와 설명을 감상해주세요.
        </p>
      )}
      {error && (
        <p role="alert" className="text-label text-danger">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          loading={pending}
          loadingText="불러오는 중"
          onClick={() => void refresh()}
        >
          작품 자료 새로 불러오기
        </Button>
        <ExhibitDonationDialog key={current.number} number={current.number} />
      </div>
    </div>
  );
}
