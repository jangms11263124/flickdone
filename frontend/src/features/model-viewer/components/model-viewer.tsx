'use client';

import { Component, useId, useState } from 'react';
import type { ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { modelDisplayName } from '@/features/files/utils/model-file';
import { useModelGeometry } from '../hooks/use-model-geometry';
import { stageGrid } from '../utils/stage-grid';
import { useViewerGestures } from './viewer-gestures';
import type { PreviewGeometry } from '../utils/parse-model';
import type {
  ModelDimensionsMm,
  ModelLoadFailure,
  ModelViewerProps,
  ViewerMarker,
  ViewerModel,
} from '../types';
import type { SceneMarker } from './model-scene';

const ModelScene = dynamic(() => import('./model-scene'), {
  ssr: false,
  loading: () => <ViewerMessage>3D 미리보기를 준비하고 있어요.</ViewerMessage>,
});

function ViewerMessage({
  children,
  error = false,
}: Readonly<{
  children: ReactNode;
  error?: boolean;
}>) {
  return (
    <div
      role={error ? 'alert' : 'status'}
      className="grid h-full place-content-center gap-3 px-6 text-center text-label text-muted-foreground"
    >
      {children}
    </div>
  );
}

class SceneBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <ViewerMessage error>
        이 환경에서는 3D 미리보기를 열 수 없어요.
      </ViewerMessage>
    ) : (
      this.props.children
    );
  }
}

/** 누르는 동안 보일 모델이 없을 때. 주소가 없어 불러오지 않는다 */
const NO_HOLD_MODEL: ViewerModel = {
  key: '',
  url: null,
  format: 'stl',
  label: '',
};

type HoldProps = Pick<
  ModelViewerProps,
  'holdModel' | 'holding' | 'corner' | 'sourceUnitMm' | 'markers'
> & {
  /** 실제 치수(mm). 있으면 3D 무대 바닥에 눈금을 깐다 */
  sizeMm?: ModelDimensionsMm | null;
  /** 누르는 동안 보일 모델의 실제 치수(mm). 있으면 그동안 이 크기로 눈금을 깐다 */
  holdSizeMm?: ModelDimensionsMm | null;
};

function ViewerSession({
  model,
  onLoadError,
  onRetry,
  ...hold
}: {
  model: ViewerModel;
  onLoadError?: (key: string, reason: ModelLoadFailure) => void;
  onRetry?: () => void;
} & HoldProps) {
  const [attempt, setAttempt] = useState(0);
  return (
    <LoadedViewer
      key={attempt}
      model={model}
      onLoadError={onLoadError}
      onRetry={onRetry ?? (() => setAttempt((value) => value + 1))}
      {...hold}
    />
  );
}

function LoadedViewer({
  model,
  onLoadError,
  onRetry,
  holdModel,
  holding = false,
  corner,
  sizeMm,
  holdSizeMm,
  sourceUnitMm,
  markers,
}: {
  model: ViewerModel;
  onLoadError?: (key: string, reason: ModelLoadFailure) => void;
  onRetry: () => void;
} & HoldProps) {
  const { preview, error } = useModelGeometry(model, onLoadError);
  // 누르는 동안 보일 모델은 미리 불러 둔다. 못 불러오면 고른 모델을 그대로 보인다
  const held = useModelGeometry(holdModel ?? NO_HOLD_MODEL, onLoadError);
  const [reset, setReset] = useState(0);
  const hintId = useId();
  const gestures = useViewerGestures();
  // 눈금은 보이는 모양의 치수로 정한다. 누르는 동안 처음 모양을 보일 때는 처음 모양의 치수로 깔아
  // 수정한 모양과 크기를 견줄 수 있게 한다(5차 QA 21번). 그 치수를 모르면 그동안 눈금을 걷는다.
  // 서버 치수가 아직 없으면(첫 화면에서 올리는 중) 파일 좌표 크기 × 고른 단위로 깐다 (S15P31D110-370)
  const showingHeld = holding && !!held.preview;
  const grid = showingHeld
    ? stageGrid(holdSizeMm)
    : stageGrid(sizeMm ?? localSize(preview?.sourceSize, sourceUnitMm));
  if (error) {
    return (
      <ViewerMessage error>
        <p>
          {error === 'MODEL_TOO_COMPLEX'
            ? '미리보기로 열기에는 복잡한 모델이에요.'
            : '3D 미리보기를 불러오지 못했어요.'}
        </p>
        <Button
          variant="secondary"
          className="justify-self-center"
          onClick={onRetry}
        >
          다시 불러오기
        </Button>
      </ViewerMessage>
    );
  }
  if (!preview)
    return <ViewerMessage>3D 모델을 불러오고 있어요.</ViewerMessage>;
  return (
    <div className="relative h-full">
      <SceneBoundary>
        <ModelScene
          geometry={
            showingHeld && held.preview
              ? held.preview.geometry
              : preview.geometry
          }
          reset={reset}
          label={modelDisplayName(model.label)}
          hintId={hintId}
          viewKey={model.key}
          grid={grid}
          gestures={gestures}
          // 점은 고른 모델 좌표 기준이라 누르는 동안 처음 모양을 보일 때는 걷는다
          markers={showingHeld ? undefined : sceneMarkers(markers, preview)}
        />
      </SceneBoundary>
      {corner && <div className="absolute top-3 left-3">{corner}</div>}
      <Button
        variant="secondary"
        size="sm"
        className="absolute top-3 right-3"
        onClick={() => setReset((value) => value + 1)}
      >
        시점 초기화
      </Button>
      {/* 넓은 화면의 왼쪽 위는 원본 파일 단위 · 분석 안내 자리라 눈금 크기는 시점 초기화 아래에 둔다.
          그보다 좁으면 단위 안내가 뷰어 밖으로 내려가 왼쪽 위가 비므로 거기에 둔다(오른쪽은 모델에 겹친다).
          모델을 볼 때 눈에 걸리지 않게 글자는 11px · 자리표시 색으로 한 단계 더 낮춘다(docs/ui-rules.md 6.1 예외, S15P31D110-380) */}
      {grid && (
        <p
          className={cn(
            'pointer-events-none absolute text-[0.6875rem] leading-4 text-placeholder tabular-nums',
            corner
              ? 'top-14 right-3'
              : 'top-3 left-3 lg:top-14 lg:right-3 lg:left-auto',
          )}
        >
          바닥 눈금 한 칸 {grid.cellMm}mm
        </p>
      )}
      {/* 조작 안내는 모델을 가리지 않게 왼쪽 아래 구석에 둔다 (S15P31D110-370). 3D 위에서 휠을 굴리면 확대하고, 밖에서는 페이지가 내려간다 */}
      <p
        id={hintId}
        className="pointer-events-none absolute bottom-3 left-3 max-w-[calc(100%-1.5rem)] text-caption text-muted-foreground"
      >
        <span className="[@media(pointer:coarse)]:hidden">
          {'드래그로 회전 · 스크롤로 확대 · 우클릭으로 이동'}
          <span className="sr-only">
            . 키보드 화살표로 회전, 더하기·빼기로 확대·축소, Home으로 시점
            초기화
          </span>
        </span>
        <span className="[@media(pointer:fine)]:hidden">
          {gestures === 'page'
            ? '두 손가락으로 돌리고 벌려서 확대해요'
            : '한 손가락으로 회전 · 두 손가락으로 확대·이동'}
        </span>
      </p>
    </div>
  );
}

/**
 * 파일 좌표의 점을 그린 모양과 같은 회전 · 중심 이동 · 축소로 옮긴다.
 * three를 이 파일에서 불러오면 3D 라이브러리가 첫 화면 묶음에 들어가므로 행렬(열 우선)을 직접 곱한다
 */
function sceneMarkers(
  markers: readonly ViewerMarker[] | undefined,
  preview: PreviewGeometry,
): SceneMarker[] | undefined {
  if (!markers || markers.length === 0) return undefined;
  const e = preview.sourceToScene.elements;
  const toScene = ([x, y, z]: ViewerMarker['point']): SceneMarker['point'] => [
    e[0] * x + e[4] * y + e[8] * z + e[12],
    e[1] * x + e[5] * y + e[9] * z + e[13],
    e[2] * x + e[6] * y + e[10] * z + e[14],
  ];
  return markers.map(({ key, point, to }) => ({
    key,
    point: toScene(point),
    ...(to && { to: toScene(to) }),
  }));
}

/** 파일 좌표 크기 × 단위(mm). 둘 중 하나라도 없으면 눈금을 깔지 않는다 */
function localSize(
  size: ModelDimensionsMm | undefined,
  unitMm: number | undefined,
): ModelDimensionsMm | null {
  if (!size || !unitMm) return null;
  return { x: size.x * unitMm, y: size.y * unitMm, z: size.z * unitMm };
}

function Dimensions({
  value,
}: Readonly<{
  value: ModelDimensionsMm | null | undefined;
}>) {
  const valid =
    value &&
    [value.x, value.y, value.z].every(
      (axis) => Number.isFinite(axis) && axis >= 0,
    );
  return (
    <dl className="border-t border-stage-border px-4 py-3 text-label">
      <dt className="text-caption text-muted-foreground">크기 (X × Y × Z)</dt>
      <dd className="mt-1 tabular-nums">
        {valid
          ? `${value.x.toFixed(1)} × ${value.y.toFixed(1)} × ${value.z.toFixed(1)} mm`
          : '치수를 아직 확인할 수 없어요.'}
      </dd>
    </dl>
  );
}

export function ModelViewer({
  model,
  dimensionsMm,
  onLoadError,
  onRetry,
  showDimensions = true,
  fillDesktop = false,
  holdModel,
  holdDimensionsMm,
  holding,
  corner,
  sourceUnitMm,
  markers,
  className,
}: Readonly<ModelViewerProps>) {
  const gestures = useViewerGestures();
  return (
    <section
      aria-label={
        model ? `${modelDisplayName(model.label)} 모델 보기` : '모델 보기'
      }
      // 넘침을 숨긴 칸이라 3D 화면(canvas)의 포커스 선을 안쪽에 긋는다. 밖에 그리면 모두 잘린다 (docs/ui-rules.md 10.1)
      className={cn(
        'w-full overflow-hidden bg-stage dark:bg-canvas [&_canvas:focus-visible]:-outline-offset-2',
        fillDesktop && 'lg:flex lg:flex-1 lg:flex-col',
        className,
      )}
    >
      <div
        // 쓰는 화면이 휴대폰 높이를 바꿀 때 고르는 이름 (제작 조건 화면 FileModelViewer compactPhone)
        data-slot="viewer-stage"
        className={cn(
          // 고객 화면(page)은 휴대폰에서 화면 아래 내용이 더 보이게 256px(812px 화면의 3분의 1)
          gestures === 'page' ? 'h-64 w-full md:h-96' : 'h-80 w-full md:h-96',
          fillDesktop && 'lg:h-auto lg:flex-1',
        )}
        aria-busy={!!model && !model.url}
      >
        {model ? (
          // 주소는 key에 넣지 않는다. 같은 모델의 주소만 새로 받으면 그린 모양과 시점을 그대로 둔다
          <ViewerSession
            key={`${model.key}:${model.format}:${model.upAxis ?? ''}`}
            model={model}
            onLoadError={onLoadError}
            onRetry={onRetry}
            holdModel={holdModel}
            holding={holding}
            corner={corner}
            sizeMm={dimensionsMm}
            holdSizeMm={holdDimensionsMm}
            sourceUnitMm={sourceUnitMm}
            markers={markers}
          />
        ) : (
          <ViewerMessage>미리 볼 파일을 선택해주세요.</ViewerMessage>
        )}
      </div>
      {model && showDimensions && <Dimensions value={dimensionsMm} />}
    </section>
  );
}
