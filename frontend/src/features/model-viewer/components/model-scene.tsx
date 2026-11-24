'use client';

import { useContext, useEffect, useMemo, useRef } from 'react';
import { Canvas, useThree } from '@react-three/fiber';
import {
  BufferAttribute,
  BufferGeometry as ThreeBufferGeometry,
  Color,
  DoubleSide,
  LineBasicMaterial,
  LineSegments,
  PerspectiveCamera,
  Spherical,
  TOUCH,
  Vector3,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { useTheme } from '@/features/theme/use-theme';
import tokens from '@/styles/tokens.json';
import {
  ViewerMaterialContext,
  ViewerPaletteContext,
  VIEWER_MATERIALS,
} from './viewer-palette';
import type { BufferGeometry } from 'three';
import type { StageGrid } from '../utils/stage-grid';
import type { ViewerGestures } from './viewer-gestures';
import { previewEdges } from '../utils/preview-edges';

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
  /** 조작 방식(viewer-gestures.tsx). 기본 page: 휴대폰에서 한 손가락 세로 스크롤을 막지 않는다 */
  gestures?: ViewerGestures;
  /** 모델 위에 찍을 점(화면 좌표). 모델 안쪽 · 뒤쪽이어도 보이게 깊이 검사 없이 그린다 */
  markers?: readonly SceneMarker[];
};

export type SceneMarker = {
  key: string;
  point: [number, number, number];
  /** 있으면 작은 점을 찍고 point와 선으로 잇는다 */
  to?: [number, number, number];
};

/** 모델 가장 긴 변(3) 기준 점 크기. 흰 테두리를 둘러 회색 모델 위에서도 보이게 한다 */
const MARKER_RADIUS = 0.045;

function Markers({
  markers,
  color,
}: Readonly<{ markers: readonly SceneMarker[]; color: string }>) {
  return markers.map(({ key, point, to }) => (
    <group key={key} position={point}>
      <mesh renderOrder={10}>
        <sphereGeometry args={[MARKER_RADIUS * 1.45, 16, 12]} />
        <meshBasicMaterial color="#ffffff" depthTest={false} />
      </mesh>
      <mesh renderOrder={11}>
        <sphereGeometry args={[MARKER_RADIUS, 16, 12]} />
        <meshBasicMaterial color={color} depthTest={false} />
      </mesh>
      {to && <MarkerEnd from={point} to={to} color={color} />}
    </group>
  ));
}

/**
 * 끝점은 작은 점, 두 점 사이는 선. 거리가 점보다 짧으면 점에 가려 보이지 않고, 확대하면 드러난다.
 * 좌표는 바깥 group(시작점) 기준이다
 */
function MarkerEnd({
  from,
  to,
  color,
}: Readonly<{
  from: SceneMarker['point'];
  to: NonNullable<SceneMarker['to']>;
  color: string;
}>) {
  const end = useMemo(
    () =>
      [to[0] - from[0], to[1] - from[1], to[2] - from[2]] satisfies [
        number,
        number,
        number,
      ],
    [from, to],
  );
  const positions = useMemo(() => new Float32Array([0, 0, 0, ...end]), [end]);
  return (
    <>
      <lineSegments renderOrder={12}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[positions, 3]} />
        </bufferGeometry>
        <lineBasicMaterial color={color} depthTest={false} />
      </lineSegments>
      <mesh position={end} renderOrder={12}>
        <sphereGeometry args={[MARKER_RADIUS * 0.55, 12, 8]} />
        <meshBasicMaterial color={color} depthTest={false} />
      </mesh>
    </>
  );
}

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
  shadows,
}: Readonly<{
  geometry: BufferGeometry;
  grid: StageGrid;
  majorColor: string;
  minorColor: string;
  shadows: boolean;
}>) {
  const helper = useMemo(() => {
    const unit = 3 / grid.longestMm;
    const floor = fadingGrid(
      floorExtentMm(grid) * unit,
      grid.cellMm * unit,
      majorColor,
      minorColor,
    );
    geometry.computeBoundingBox();
    floor.position.y = geometry.boundingBox?.min.y ?? 0;
    return floor;
  }, [geometry, grid, majorColor, minorColor]);
  useEffect(
    () => () => {
      helper.geometry.dispose();
      for (const material of [helper.material].flat()) material.dispose();
    },
    [helper],
  );
  return (
    <group>
      <primitive object={helper} />
      {shadows && (
        <mesh
          receiveShadow
          rotation={[-Math.PI / 2, 0, 0]}
          position={[0, helper.position.y - 0.006, 0]}
        >
          <planeGeometry args={[FLOOR_SCALE * 3, FLOOR_SCALE * 3]} />
          <shadowMaterial transparent opacity={0.24} />
        </mesh>
      )}
    </group>
  );
}

/** 바닥을 모델의 가장 긴 변의 이만큼까지 깔아 화면 끝까지 눈금이 보이게 한다(끝은 흐려져 끝없는 바닥처럼 보인다) */
const FLOOR_SCALE = 16;
/** 한 변의 칸 수 상한 (선이 너무 많아 느려지지 않게) */
const MAX_FLOOR_CELLS = 400;

/** 바닥 한 변 길이(mm). 칸 크기의 배수이고, 눈금 기준(stageGrid)보다 좁아지지 않는다 */
function floorExtentMm(grid: StageGrid) {
  const wide = Math.ceil((grid.longestMm * FLOOR_SCALE) / grid.cellMm);
  const cells = Math.min(
    MAX_FLOOR_CELLS,
    Math.max(wide, grid.extentMm / grid.cellMm),
  );
  return cells * grid.cellMm;
}

/**
 * 가운데에서 멀어질수록 흐려지는 바닥 눈금. 선마다 끝 → 가운데 → 끝 세 점으로 그어 끝을 투명하게 하므로
 * 바닥 가장자리가 보이지 않고 화면 끝까지 이어진 것처럼 보인다. 가운데 두 선은 진한 색(major)이다
 */
function fadingGrid(
  size: number,
  step: number,
  majorColor: string,
  minorColor: string,
) {
  const half = size / 2;
  const count = Math.round(half / step);
  const positions: number[] = [];
  const colors: number[] = [];
  const major = new Color(majorColor);
  const minor = new Color(minorColor);
  // 가운데에서 가장자리로 갈수록 0에 가까워진다. 가운데 근처는 진하게 남긴다
  const fade = (distance: number) =>
    Math.max(0, 1 - distance / half) ** 1.5 * 0.85;
  const push = (
    from: [number, number],
    to: [number, number],
    color: Color,
    alphaFrom: number,
    alphaTo: number,
  ) => {
    positions.push(from[0], 0, from[1], to[0], 0, to[1]);
    // 두 끝점의 RGBA
    colors.push(
      color.r,
      color.g,
      color.b,
      alphaFrom,
      color.r,
      color.g,
      color.b,
      alphaTo,
    );
  };
  for (let i = -count; i <= count; i += 1) {
    const offset = i * step;
    const color = i === 0 ? major : minor;
    const middle = fade(Math.abs(offset));
    // x 방향 선과 z 방향 선을 각각 끝 → 가운데, 가운데 → 끝 두 토막으로
    push([-half, offset], [0, offset], color, 0, middle);
    push([0, offset], [half, offset], color, middle, 0);
    push([offset, -half], [offset, 0], color, 0, middle);
    push([offset, 0], [offset, half], color, middle, 0);
  }
  const lines = new ThreeBufferGeometry();
  lines.setAttribute(
    'position',
    new BufferAttribute(new Float32Array(positions), 3),
  );
  lines.setAttribute('color', new BufferAttribute(new Float32Array(colors), 4));
  const material = new LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    depthWrite: false,
  });
  return new LineSegments(lines, material);
}

/** 처음 보는 방향 (참조 테스트 페이지와 같은 비스듬한 위 앞쪽) */
const VIEW_DIRECTION = new Vector3(4.4, 2.3, 6.4).normalize();
/** 꽉 채운 모델 둘레에 남길 여유 (조작 안내 · 단추와 겹치지 않을 만큼) */
const FIT_MARGIN = 1.08;

/**
 * 모델 상자 꼭짓점 8개가 모두 화면 안에 드는 가장 가까운 카메라 거리.
 * 꼭짓점마다 보는 방향 기준 가로 · 세로 · 깊이로 나눠, 그 점이 화면 끝에 닿는 거리를 구해 가장 먼 것을 쓴다
 */
function fitDistance(geometry: BufferGeometry, fov: number, aspect: number) {
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  const tanV = Math.tan((fov * Math.PI) / 360);
  const tanH = tanV * (aspect > 0 ? aspect : 1);
  if (!box || box.isEmpty()) {
    return ((geometry.boundingSphere?.radius ?? 2.6) / tanV) * FIT_MARGIN;
  }
  const right = new Vector3(0, 1, 0).cross(VIEW_DIRECTION).normalize();
  const up = VIEW_DIRECTION.clone().cross(right).normalize();
  const corner = new Vector3();
  let distance = 0;
  for (const x of [box.min.x, box.max.x]) {
    for (const y of [box.min.y, box.max.y]) {
      for (const z of [box.min.z, box.max.z]) {
        corner.set(x, y, z);
        const depth = corner.dot(VIEW_DIRECTION);
        distance = Math.max(
          distance,
          depth + Math.abs(corner.dot(right)) / tanH,
          depth + Math.abs(corner.dot(up)) / tanV,
        );
      }
    }
  }
  return distance * FIT_MARGIN;
}

function Model({
  geometry,
  reset,
  label,
  hintId,
  viewKey,
  gestures = 'page',
  color,
  opacity,
  edgeColor,
  enhanced,
}: SceneProps & {
  color: string;
  opacity: number;
  edgeColor: string;
  enhanced: boolean;
}) {
  const edges = useMemo(
    () => (enhanced ? previewEdges(geometry) : null),
    [geometry, enhanced],
  );
  // Three.js의 가변 객체는 렌더 중 훅 값에서 고치지 않고, effect에서 store의 get()으로 꺼냅니다.
  const get = useThree((state) => state.get);
  const size = useThree((state) => state.size);
  const controls = useRef<OrbitControls | null>(null);
  const fit = useRef(() => {});
  // 마지막으로 시점을 맞춘 조건. 같은 viewKey에서 모양만 바뀌면 다시 맞추지 않는다
  const fitted = useRef<string | null>(null);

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
    // 휠은 3D 위에서만 확대한다. OrbitControls가 휠을 받으면 기본 동작(페이지 스크롤)을 막고, 3D 밖에서는 페이지가 내려간다 (S15P31D110-370)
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
    // 보는 방향에서 모델 상자가 화면에 꽉 차는 거리. 구(boundingSphere)로 재면 긴 모델이 작게 보여 상자 꼭짓점으로 잰다 (S15P31D110-370)
    const distance = fitDistance(
      geometry,
      camera.fov,
      size.width / size.height,
    );
    const resetView = () => {
      camera.position.copy(VIEW_DIRECTION.clone().multiplyScalar(distance));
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
    <group>
      <mesh
        castShadow={enhanced && opacity === 1}
        receiveShadow={enhanced && opacity === 1}
      >
        <primitive object={geometry} attach="geometry" dispose={null} />
        <meshStandardMaterial
          color={color}
          metalness={0.02}
          roughness={enhanced ? 0.42 : 0.67}
          side={DoubleSide}
          transparent={opacity < 1}
          opacity={opacity}
          depthWrite={opacity === 1}
        />
      </mesh>
      {edges && (
        <lineSegments>
          <primitive object={edges} attach="geometry" dispose={null} />
          <lineBasicMaterial color={edgeColor} transparent opacity={0.35} />
        </lineSegments>
      )}
    </group>
  );
}

/** 참조 테스트 페이지와 같은 demand 렌더링·DPR 상한·카메라 방향입니다. */
export default function ModelScene(props: Readonly<SceneProps>) {
  const { resolvedTheme } = useTheme();
  const override = useContext(ViewerPaletteContext);
  const themeColors =
    resolvedTheme === 'dark' ? tokens.themes.dark : tokens.color;
  const palette = override ?? themeColors;
  const materialCode = useContext(ViewerMaterialContext);
  const appearance = materialCode ? VIEWER_MATERIALS[materialCode] : undefined;
  const lighting = tokens.viewer.lighting;
  const museumLighting = tokens.viewer.museumLighting;
  return (
    <Canvas
      shadows={!override}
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
      {override ? (
        <>
          <ambientLight intensity={1.15} />
          <hemisphereLight
            args={[museumLighting.sky, museumLighting.ground, 1.6]}
          />
          <directionalLight
            position={[-4, 5, 5]}
            intensity={2.4}
            color={museumLighting.key}
          />
          <directionalLight
            position={[4, 1, -3]}
            intensity={1.8}
            color={museumLighting.fill}
          />
        </>
      ) : (
        <>
          <ambientLight intensity={0.25} />
          <hemisphereLight args={[lighting.sky, lighting.ground, 0.65]} />
          <spotLight
            castShadow
            position={[-3, 5, 4]}
            intensity={140}
            angle={0.6}
            penumbra={0.7}
            color={lighting.key}
            shadow-mapSize={[1024, 1024]}
            shadow-camera-near={0.1}
            shadow-camera-far={20}
            shadow-normalBias={0.025}
          />
          <directionalLight
            position={[4, 2, 3]}
            intensity={0.65}
            color={lighting.fill}
          />
          <directionalLight
            position={[2, 4, -5]}
            intensity={1.3}
            color={lighting.rim}
          />
        </>
      )}
      <Model
        {...props}
        color={
          override?.['viewer-model'] ??
          appearance?.color ??
          themeColors['viewer-model']
        }
        opacity={appearance?.opacity ?? 1}
        edgeColor={
          override?.['viewer-grid-major'] ?? themeColors['viewer-edge']
        }
        enhanced={!override}
      />
      {props.grid && (
        <StageFloor
          geometry={props.geometry}
          grid={props.grid}
          majorColor={palette['viewer-grid-major']}
          minorColor={palette['viewer-grid-minor']}
          shadows={!override}
        />
      )}
      {props.markers && props.markers.length > 0 && (
        <Markers markers={props.markers} color={themeColors.danger} />
      )}
    </Canvas>
  );
}
