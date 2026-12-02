'use client';

import dynamic from 'next/dynamic';
import { useEffect, useRef, useState, type ReactNode } from 'react';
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
    loading: () => (
      <p // NOSONAR: 시각장애 관람객용 VoiceOver(iOS Safari)에서 <output>이 role=status와 다르게 읽힐 수 있어 검증된 role=status 유지
        role="status"
      >
        3D 감상을 준비하고 있어요.
      </p>
    ),
  },
);

/**
 * 촉각 모델 파일을 기억할 이름 (5차 QA). 서명 주소는 볼 때마다 바뀌지만 저장소 키(주소의 경로)는 모델을 바꿀 때만 바뀐다.
 * 주소를 읽지 못하면 기억하지 않는다
 */
function modelCacheKey(number: number, url: string): string | undefined {
  try {
    return `exhibit:${number}:${new URL(url).pathname}`;
  } catch {
    return undefined;
  }
}

/**
 * 원화와 출력용 촉각 모델을 같은 자리에서 감상한다. 모델은 선택한 뒤에만 불러오고, 한 번 받은 모델은 탭이 열린 동안 다시 받지 않는다.
 * 감상 방식은 늘 원화 보기에서 시작한다(다른 화면에 갔다 와도, 5차 QA)
 */
export function ExhibitArtwork({
  exhibit,
}: Readonly<{ exhibit: PublicExhibit }>) {
  const [view, setView] = useState<'original' | 'model'>('original');
  // 화면 이동 때 Next가 이 화면을 숨겨 두었다가 되살려도 원화 보기로 돌아오게, 숨겨질 때 되돌린다
  useEffect(() => () => setView('original'), []);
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

  let stage: ReactNode;
  if (view === 'original') {
    stage = (
      <ExhibitImage
        key={`image:${revision}`}
        url={current.imageUrl}
        title={current.title}
        onError={() => void refresh('image')}
      />
    );
  } else if (current.modelUrl && current.modelFormat) {
    stage = (
      <div className="min-w-0">
        <ModelViewer
          key={`model:${revision}`}
          model={{
            key: `exhibit:${current.number}:${revision}`,
            url: current.modelUrl,
            format: current.modelFormat === 'OBJ' ? 'obj' : 'stl',
            label: `${current.title} 촉각 모델`,
            cacheKey: modelCacheKey(current.number, current.modelUrl),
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
    );
  } else {
    stage = (
      <p className="grid aspect-[4/3] place-content-center rounded-stage bg-stage px-6 text-center text-muted-foreground">
        공개된 촉각 모델이 아직 없어요. 원화와 설명을 감상해주세요.
      </p>
    );
  }

  return (
    <div className="grid min-w-0 gap-4">
      <fieldset
        aria-label="작품 감상 방식"
        className="flex min-w-0 flex-wrap gap-2"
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
      </fieldset>
      {stage}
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
