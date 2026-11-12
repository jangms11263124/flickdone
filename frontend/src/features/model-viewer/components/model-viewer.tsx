'use client';

import { Component, useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useModelGeometry } from '../hooks/use-model-geometry';
import { stageGrid } from '../utils/stage-grid';
import { useViewerGestures } from './viewer-gestures';
import type {
  ModelDimensionsMm,
  ModelLoadFailure,
  ModelViewerProps,
  ViewerModel,
} from '../types';

const ModelScene = dynamic(() => import('./model-scene'), {
  ssr: false,
  loading: () => <ViewerMessage>3D 미리보기를 준비하고 있어요.</ViewerMessage>,
});

function ViewerMessage({
  children,
  error = false,
}: {
  children: ReactNode;
  error?: boolean;
}) {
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

type HoldProps = Pick<ModelViewerProps, 'holdModel' | 'holding' | 'corner'> & {
  /** 실제 치수(mm). 있으면 3D 무대 바닥에 눈금을 깐다 */
  sizeMm?: ModelDimensionsMm | null;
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
  const wheelHint = useWheelHint();
  // 눈금은 지금 모양의 치수로 정한다. 누르는 동안 처음 모양을 보일 때는 치수가 달라 눈금을 걷는다
  const showingHeld = holding && !!held.preview;
  const grid = showingHeld ? null : stageGrid(sizeMm);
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
          label={model.label}
          hintId={hintId}
          viewKey={model.key}
          grid={grid}
          gestures={gestures}
          onPlainWheel={wheelHint.show}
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
          그보다 좁으면 단위 안내가 뷰어 밖으로 내려가 왼쪽 위가 비므로 거기에 둔다(오른쪽은 모델에 겹친다) */}
      {grid && (
        <p
          className={cn(
            'pointer-events-none absolute text-caption text-muted-foreground tabular-nums',
            corner
              ? 'top-14 right-3'
              : 'top-3 left-3 lg:top-14 lg:right-3 lg:left-auto',
          )}
        >
          바닥 눈금 한 칸 {grid.cellMm}mm
        </p>
      )}
      {/* 그냥 휠을 굴리면 페이지가 내려가고, 확대 방법을 1.5초 알린다(구글 지도처럼). 키보드 안내는 아래 줄에 있다 */}
      {wheelHint.visible && (
        <p
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 grid place-items-center bg-background/60 px-6 text-center text-body font-semibold"
        >
          {wheelHint.key}을 누른 채 스크롤하면 확대돼요
        </p>
      )}
      <p
        id={hintId}
        className="pointer-events-none absolute right-3 bottom-3 left-3 text-center text-caption text-muted-foreground"
      >
        <span className="[@media(pointer:coarse)]:hidden">
          {gestures === 'page'
            ? 'Ctrl+스크롤로 확대 · 드래그로 회전 · 우클릭으로 이동'
            : '드래그로 회전 · 스크롤로 확대 · 우클릭으로 이동'}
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

const WHEEL_HINT_MS = 1500;

/** 그냥 휠을 굴렸을 때 잠깐 보일 확대 안내. 맥은 ⌘, 그 밖은 Ctrl */
function useWheelHint() {
  const [visible, setVisible] = useState(false);
  const [key, setKey] = useState('Ctrl');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const show = () => {
    setKey(/Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘' : 'Ctrl');
    setVisible(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setVisible(false), WHEEL_HINT_MS);
  };
  return { visible, key, show };
}

function Dimensions({
  value,
}: {
  value: ModelDimensionsMm | null | undefined;
}) {
  const valid =
    value &&
    [value.x, value.y, value.z].every(
      (axis) => Number.isFinite(axis) && axis >= 0,
    );
  return (
    <dl className="border-t border-border px-4 py-3 text-label">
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
  holding,
  corner,
  className,
}: Readonly<ModelViewerProps>) {
  const gestures = useViewerGestures();
  return (
    <section
      aria-label={model ? `${model.label} 모델 보기` : '모델 보기'}
      // 넘침을 숨긴 칸이라 3D 화면(canvas)의 포커스 선을 안쪽에 긋는다. 밖에 그리면 모두 잘린다 (docs/ui-rules.md 10.1)
      className={cn(
        'w-full overflow-hidden bg-stage dark:bg-canvas [&_canvas:focus-visible]:-outline-offset-2',
        fillDesktop && 'lg:flex lg:flex-1 lg:flex-col',
        className,
      )}
    >
      <div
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
          />
        ) : (
          <ViewerMessage>미리 볼 파일을 선택해주세요.</ViewerMessage>
        )}
      </div>
      {model && showDimensions && <Dimensions value={dimensionsMm} />}
    </section>
  );
}
