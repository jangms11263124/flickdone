'use client';

import { useEffect, useMemo, useRef } from 'react';
import { Canvas, useThree } from '@react-three/fiber';
import {
  DoubleSide,
  GridHelper,
  PerspectiveCamera,
  Spherical,
  TOUCH,
  Vector3,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { useTheme } from '@/features/theme/use-theme';
import tokens from '@/styles/tokens.json';
import type { BufferGeometry } from 'three';
import type { StageGrid } from '../utils/stage-grid';
import type { ViewerGestures } from './viewer-gestures';

type SceneProps = {
  geometry: BufferGeometry;
  reset: number;
  label: string;
  hintId: string;
  /**
   * 바뀔 때만 시점을 다시 맞춘다. 없으면 geometry가 바뀔 때마다 맞춘다.
   * 같은 모델의 다른 모양(누르는 동안 처음 모양)으로 바꿀 때는 그대로 두어 카메라 각도를 지킨다 (S15P31D110-236)
   */
  viewKey?: string;
  /** 실제 크기(mm)를 알면 모델 아래 바닥에 눈금을 깐다 */
  grid?: StageGrid | null;
  /** 조작 방식(viewer-gestures.tsx). 기본 page: 페이지 스크롤을 막지 않는다 */
  gestures?: ViewerGestures;
  /** page 방식에서 Ctrl 없이 3D 위로 휠을 굴렸다. 확대 방법을 잠깐 알린다 */
  onPlainWheel?: () => void;
};

/** 3D 위에서 막지 않을 터치 동작. page는 세로 스크롤을 브라우저에 맡긴다 */
function touchAction(gestures: ViewerGestures) {
  return gestures === 'page' ? 'pan-y' : 'none';
}

/**
 * 모델 아래 바닥 눈금. 미리보기 모양은 가장 긴 변을 3으로 맞춰 그리므로(parse-model) 실제 mm를 같은 비율로 줄인다.
 * 단위를 잘못 고르면(inch 파일을 mm로) 모델이 눈금 한 칸보다 작거나 바닥을 넘쳐 바로 드러난다
 */
function StageFloor({
  geometry,
  grid,
  majorColor,
  minorColor,
}: Readonly<{
  geometry: BufferGeometry;
  grid: StageGrid;
  majorColor: string;
  minorColor: string;
}>) {
  const helper = useMemo(() => {
    const unit = 3 / grid.longestMm;
    const cells = Math.round(grid.extentMm / grid.cellMm);
    const floor = new GridHelper(
      grid.extentMm * unit,
      cells,
      majorColor,
      minorColor,
    );
    for (const material of [floor.material].flat()) {
      material.transparent = true;
      material.opacity = 0.7;
      material.depthWrite = false;
    }
    geometry.computeBoundingBox();
    floor.position.y = geometry.boundingBox?.min.y ?? 0;
    return floor;
  }, [
    geometry,
    grid.cellMm,
    grid.extentMm,
    grid.longestMm,
    majorColor,
    minorColor,
  ]);
  useEffect(
    () => () => {
      helper.geometry.dispose();
      for (const material of [helper.material].flat()) material.dispose();
    },
    [helper],
  );
  return <primitive object={helper} />;
}

function Model({
  geometry,
  reset,
  label,
  hintId,
  viewKey,
  gestures = 'page',
  onPlainWheel,
  color,
}: SceneProps & { color: string }) {
  // Three.js의 가변 객체는 렌더 중 훅 값에서 고치지 않고, effect에서 store의 get()으로 꺼냅니다.
  const get = useThree((state) => state.get);
  const size = useThree((state) => state.size);
  const controls = useRef<OrbitControls | null>(null);
  const fit = useRef(() => {});
  // 마지막으로 시점을 맞춘 조건. 같은 viewKey에서 모양만 바뀌면 다시 맞추지 않는다
  const fitted = useRef<string | null>(null);
  const plainWheel = useRef(onPlainWheel);
  useEffect(() => {
    plainWheel.current = onPlainWheel;
  }, [onPlainWheel]);

  useEffect(() => {
    const { camera, gl, invalidate } = get();
    const orbit = new OrbitControls(camera, gl.domElement);
    controls.current = orbit;
    orbit.enableDamping = false;
    orbit.enablePan = true;
    orbit.maxPolarAngle = Math.PI * 0.94;
    const render = () => invalidate();
    orbit.addEventListener('change', render);
    const canvas = gl.domElement;
    // OrbitControls는 연결할 때 touch-action: none을 걸어 3D 위 세로 스크롤을 막는다. page 방식은 되돌린다.
    // 한 손가락은 페이지 스크롤로 두고, 두 손가락으로 돌리기(가로) · 벌려서 확대한다
    canvas.style.touchAction = touchAction(gestures);
    if (gestures === 'page') {
      orbit.touches = { ONE: null, TWO: TOUCH.DOLLY_ROTATE };
    }
    // page 방식의 그냥 휠은 페이지 스크롤로 넘긴다. 캔버스보다 먼저(부모의 잡기 단계에서) 막아 OrbitControls가 받지 못하게 한다.
    // Ctrl · ⌘ 휠과 터치패드 벌리기(ctrlKey가 붙어 온다)만 확대한다
    const wrapper = canvas.parentElement;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) return;
      event.stopPropagation();
      plainWheel.current?.();
    };
    if (gestures === 'page') {
      wrapper?.addEventListener('wheel', onWheel, { capture: true });
    }
    canvas.tabIndex = 0;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', `${label} 3D 미리보기`);
    canvas.setAttribute('aria-describedby', hintId);
    const onKey = (event: KeyboardEvent) => {
      if (
        ![
          'ArrowLeft',
          'ArrowRight',
          'ArrowUp',
          'ArrowDown',
          '+',
          '=',
          '-',
          'Home',
        ].includes(event.key)
      )
        return;
      event.preventDefault();
      if (event.key === 'Home') return fit.current();
      const offset = camera.position.clone().sub(orbit.target);
      const spherical = new Spherical().setFromVector3(offset);
      if (event.key === 'ArrowLeft') spherical.theta -= 0.12;
      if (event.key === 'ArrowRight') spherical.theta += 0.12;
      if (event.key === 'ArrowUp') spherical.phi -= 0.12;
      if (event.key === 'ArrowDown') spherical.phi += 0.12;
      if (event.key === '+' || event.key === '=') spherical.radius *= 0.85;
      if (event.key === '-') spherical.radius /= 0.85;
      spherical.phi = Math.max(
        0.05,
        Math.min(orbit.maxPolarAngle, spherical.phi),
      );
      camera.position
        .copy(orbit.target)
        .add(offset.setFromSpherical(spherical));
      orbit.update();
      invalidate();
    };
    canvas.addEventListener('keydown', onKey);
    return () => {
      wrapper?.removeEventListener('wheel', onWheel, { capture: true });
      canvas.removeEventListener('keydown', onKey);
      orbit.removeEventListener('change', render);
      orbit.dispose();
      controls.current = null;
    };
  }, [get, label, hintId, gestures]);

  useEffect(() => {
    const { camera, invalidate } = get();
    if (!(camera instanceof PerspectiveCamera)) return;
    const radius = geometry.boundingSphere?.radius ?? 2.6;
    const vertical = (camera.fov * Math.PI) / 180;
    const horizontal =
      2 * Math.atan(Math.tan(vertical / 2) * (size.width / size.height));
    const distance =
      (radius / Math.sin(Math.min(vertical, horizontal) / 2)) * 1.15;
    const resetView = () => {
      camera.position.copy(
        new Vector3(4.4, 2.3, 6.4).normalize().multiplyScalar(distance),
      );
      camera.near = Math.max(radius / 100, 0.001);
      camera.far = distance * 20;
      camera.updateProjectionMatrix();
      const orbit = controls.current;
      if (orbit) {
        orbit.target.set(0, 0, 0);
        orbit.minDistance = radius * 0.2;
        orbit.maxDistance = distance * 5;
        orbit.update();
      }
      invalidate();
    };
    fit.current = resetView;
    const fitKey =
      viewKey === undefined
        ? null
        : `${viewKey}:${reset}:${size.width}:${size.height}:${label}:${hintId}`;
    if (fitKey !== null && fitted.current === fitKey) return;
    fitted.current = fitKey;
    resetView();
  }, [get, geometry, reset, size.width, size.height, label, hintId, viewKey]);

  return (
    <mesh>
      <primitive object={geometry} attach="geometry" dispose={null} />
      <meshStandardMaterial
        color={color}
        metalness={0.02}
        roughness={0.67}
        side={DoubleSide}
      />
    </mesh>
  );
}

/** 참조 테스트 페이지와 같은 demand 렌더링·DPR 상한·카메라 방향입니다. */
export default function ModelScene(props: SceneProps) {
  const { resolvedTheme } = useTheme();
  const palette = resolvedTheme === 'dark' ? tokens.themes.dark : tokens.color;
  return (
    <Canvas
      frameloop="demand"
      dpr={[1, 1.5]}
      camera={{ position: [4.4, 2.3, 6.4], fov: 34, near: 0.01, far: 200 }}
      gl={{ antialias: true, alpha: true }}
      // 위 단계(감싼 칸)의 touch-action도 함께 따지므로 캔버스와 같은 값을 둔다
      style={{ touchAction: touchAction(props.gestures ?? 'page') }}
      fallback={
        <p className="p-6 text-label text-muted-foreground">
          이 브라우저에서는 3D 미리보기를 열 수 없어요.
        </p>
      }
    >
      <ambientLight intensity={1.15} />
      <hemisphereLight args={['#e4efff', '#182a45', 1.6]} />
      <directionalLight position={[-4, 5, 5]} intensity={2.4} color="#eff6ff" />
      <directionalLight position={[4, 1, -3]} intensity={1.8} color="#3e83ff" />
      <Model {...props} color={palette['viewer-model']} />
      {props.grid && (
        <StageFloor
          geometry={props.geometry}
          grid={props.grid}
          majorColor={palette['viewer-grid-major']}
          minorColor={palette['viewer-grid-minor']}
        />
      )}
    </Canvas>
  );
}
