'use client';

import {
  Canvas,
  useFrame,
  useLoader,
  useThree,
  type RootState,
} from '@react-three/fiber';
import {
  Component,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
} from 'react';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export type SceneResult = 'ready' | 'failed' | 'unsupported';

type Props = {
  progress: MutableRefObject<number>;
  onReady: (result: SceneResult) => void;
  onDeviceOpacity: (opacity: number) => void;
};
const W = 1672,
  H = 941,
  IMAGE_W = 12.8,
  IMAGE_H = (IMAGE_W * H) / W;
// 한 프레임 사이 스크롤 진행이 이만큼 넘게 바뀌면 이동으로 보고 장면을 바로 맞춘다.
const JUMP = 0.25;
const EYE = 12,
  CENTER_Y = 3.6,
  UNDER_PLATE = 5.49,
  WATER = 1.46;
const lerp = THREE.MathUtils.lerp;
const smooth = (n: number) => {
  n = THREE.MathUtils.clamp(n, 0, 1);
  return n * n * (3 - 2 * n);
};
const range = (p: number, a: number, b: number) => smooth((p - a) / (b - a));

function setMaterialFade(materials: THREE.Material[], fade: number) {
  for (const material of materials) {
    material.opacity = 1 - fade;
  }
}

// Camera-projected UVs preserve the source photograph at the reference pose.
// Surfaces occupy different depths, so an actual camera move introduces parallax.
function project(x: number, y: number, depth: number) {
  const factor = (EYE - depth) / EYE;
  return [
    (x / W - 0.5) * IMAGE_W * factor,
    CENTER_Y + (0.5 - y / H) * IMAGE_H * factor,
    depth,
  ];
}
function chamberDepth(x: number, y: number) {
  const u = THREE.MathUtils.clamp(x / W, 0, 1),
    v = THREE.MathUtils.clamp(y / H, 0, 1);
  const side = Math.min(u, 1 - u);
  const wall = lerp(2, -6.2, smooth(side / 0.205));
  if (v < 0.685) return wall;
  const tank = lerp(-2.45, 2.4, smooth((v - 0.685) / 0.17));
  return Math.max(wall, tank);
}
function chamberGeometry() {
  const g = new THREE.BufferGeometry(),
    positions: number[] = [],
    uv: number[] = [],
    indices: number[] = [];
  const cols = 144,
    rows = 96;
  // Extend the boundary with clamped edge texels, keeping camera parallax from
  // exposing the rectangular end of the source photo.
  for (let j = 0; j <= rows; j++)
    for (let i = 0; i <= cols; i++) {
      const x = -160 + (i / cols) * (W + 320),
        y = -160 + (j / rows) * (H + 320);
      positions.push(...project(x, y, chamberDepth(x, y)));
      uv.push(x / W, 1 - y / H);
      if (i < cols && j < rows) {
        const n = j * (cols + 1) + i;
        indices.push(n, n + cols + 1, n + 1, n + 1, n + cols + 1, n + cols + 2);
      }
    }
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}
function photoPatch(points: [number, number, number][]) {
  if (points.length === 4) {
    // Fine subdivisions keep camera-projected UVs correct across the sloped
    // underside; a single large quad produces diagonal texture distortion.
    const cols = 64,
      rows = 18,
      positions: number[] = [],
      uv: number[] = [],
      indices: number[] = [];
    for (let j = 0; j <= rows; j++)
      for (let i = 0; i <= cols; i++) {
        const u = i / cols,
          v = j / rows;
        const point = [0, 1, 2].map((axis) =>
          lerp(
            lerp(points[0][axis], points[1][axis], u),
            lerp(points[3][axis], points[2][axis], u),
            v,
          ),
        );
        positions.push(...project(point[0], point[1], point[2]));
        uv.push(point[0] / W, 1 - point[1] / H);
        if (i < cols && j < rows) {
          const n = j * (cols + 1) + i;
          indices.push(
            n,
            n + cols + 1,
            n + 1,
            n + 1,
            n + cols + 1,
            n + cols + 2,
          );
        }
      }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(indices);
    g.computeVertexNormals();
    return g;
  }
  const shape = new THREE.Shape();
  points.forEach(([x, y], i) =>
    i ? shape.lineTo(x, -y) : shape.moveTo(x, -y),
  );
  shape.closePath();
  const g = new THREE.ShapeGeometry(shape);
  const pos = g.getAttribute('position'),
    uv = g.getAttribute('uv');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i),
      y = -pos.getY(i);
    const nearest = points.reduce(
      (a, b) =>
        Math.hypot(x - b[0], y - b[1]) < Math.hypot(x - a[0], y - a[1]) ? b : a,
      points[0],
    );
    const world = project(x, y, nearest[2]);
    pos.setXYZ(i, world[0], world[1], world[2]);
    uv.setXY(i, x / W, 1 - y / H);
  }
  pos.needsUpdate = true;
  uv.needsUpdate = true;
  g.computeVertexNormals();
  return g;
}

type CameraRig = {
  positions: THREE.Vector3[];
  desired: THREE.Vector3;
  look: THREE.Vector3;
};

// 진행도 p에 맞춰 카메라 위치 · 화각 · 화면 밀기(view offset)를 정한다.
function aimCamera(
  camera: RootState['camera'],
  size: RootState['size'],
  p: number,
  move: number,
  { positions, desired, look }: CameraRig,
) {
  const times = [0, 0.24, 0.44, 0.69, 0.85];
  let index = 0;
  while (index < times.length - 2 && p > times[index + 1]) index++;
  const t = range(p, times[index], times[index + 1]);
  desired.copy(positions[index]).lerp(positions[index + 1], t);
  if (p >= 0.85) desired.set(0, 3.6, lerp(11.7, 9.3, move));
  look.set(0, 3.6, lerp(-0.5, -0.1, move));
  const mobile = size.width < 760 && !(size.width >= 500 && size.height < 650);
  const perspective = camera as THREE.PerspectiveCamera;
  if (mobile) {
    const distance = lerp(17, 17.3, move);
    desired.sub(look).normalize().multiplyScalar(distance).add(look);
    perspective.fov = 36;
  } else {
    // Keep the photographic chamber immersive on both 16:9 and taller desktop screens.
    perspective.fov = THREE.MathUtils.radToDeg(
      2 *
        Math.atan(
          (IMAGE_H * Math.max(1, 1.6 / (size.width / size.height))) /
            (2 * EYE),
        ),
    );
  }
  camera.position.copy(desired);
  camera.lookAt(look);
  perspective.setViewOffset(
    size.width,
    size.height,
    mobile ? 0 : lerp(0, size.width * 0.205, move),
    mobile ? -size.height * 0.2 : 0,
    size.width,
    size.height,
  );
  perspective.updateProjectionMatrix();
}

function Stage({
  progress,
  onReady,
  onDeviceOpacity,
  redrawRef,
}: Props & { redrawRef: MutableRefObject<(() => void) | null> }) {
  const [reference, background] = useLoader(THREE.TextureLoader, [
    '/landing/reference.webp',
    '/landing/chamber-clean.webp',
  ]);
  const source = useLoader(STLLoader, '/landing/assembly-body.stl');
  const body = useMemo(() => {
    const clone = source.clone();
    clone.deleteAttribute('normal');
    const g = mergeVertices(clone, 0.00003);
    g.computeVertexNormals();
    clone.dispose();
    return g;
  }, [source]);
  const textures = useMemo(() => {
    for (const texture of [reference, background]) {
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = 8;
    }
    return { reference, background };
  }, [reference, background]);
  const room = useMemo(() => chamberGeometry(), []);
  const patches = useMemo(
    () => [
      photoPatch([
        [279, 154, 0.5],
        [1399, 154, 0.5],
        [1399, 215, 0.5],
        [279, 215, 0.5],
      ]),
      photoPatch([
        [279, 215, 0.5],
        [1399, 215, 0.5],
        [1258, 306, -6],
        [423, 306, -6],
      ]),
      photoPatch([
        [442, 141, 0.5],
        [1235, 141, 0.5],
        [1235, 154, 0.5],
        [442, 154, 0.5],
      ]),
      photoPatch([
        [616, 141, 0.5],
        [616, 71, 0.5],
        [691, 71, 0.5],
        [691, 53, 0.5],
        [955, 53, 0.5],
        [955, 68, 0.5],
        [1049, 68, 0.5],
        [1049, 141, 0.5],
      ]),
    ],
    [],
  );
  const roomMaterial = useRef<THREE.MeshBasicMaterial>(null),
    plate = useRef<THREE.Group>(null),
    device = useRef<THREE.Group>(null),
    model = useRef<THREE.Mesh>(null),
    supports = useRef<THREE.Group>(null);
  const printedMaterial = useRef<THREE.MeshStandardMaterial>(null),
    materials = useRef<THREE.Material[]>([]);
  const eased = useRef(progress.current),
    target = useRef(progress.current),
    reduced = useRef(false),
    previous = useRef(-1);
  const clip = useMemo(
    () => [new THREE.Plane(new THREE.Vector3(0, 1, 0), -WATER)],
    [],
  );
  const positions = useMemo(
    () => [
      new THREE.Vector3(0.9, 3.88, 13.1),
      new THREE.Vector3(-0.55, 3.57, 11.8),
      new THREE.Vector3(0, 3.6, 12),
      new THREE.Vector3(0.5, 3.74, 12.25),
      new THREE.Vector3(0, 3.6, 11.7),
    ],
    [],
  );
  const desired = useMemo(() => new THREE.Vector3(), []),
    look = useMemo(() => new THREE.Vector3(), []);
  const supportPoints = useMemo(() => {
    const probe = new THREE.Mesh(
      body,
      new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
    );
    probe.updateMatrixWorld();
    const ray = new THREE.Raycaster(),
      hits: THREE.Vector3[] = [];
    for (const x of [-0.3, -0.15, 0, 0.15, 0.3])
      for (const z of [-0.15, 0.05, 0.22]) {
        ray.set(new THREE.Vector3(x, 3.2, z), new THREE.Vector3(0, -1, 0));
        const hit = ray.intersectObject(probe)[0];
        if (hit && hit.point.y > 2.28) hits.push(hit.point);
      }
    probe.material.dispose();
    hits.sort((a, b) => b.y - a.y);
    return hits.slice(0, 8);
  }, [body]);
  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)'),
      update = () => {
        reduced.current = media.matches;
      };
    update();
    media.addEventListener('change', update);
    device.current?.traverse((node) => {
      if (node instanceof THREE.Mesh) {
        for (const m of Array.isArray(node.material)
          ? node.material
          : [node.material]) {
          m.transparent = true;
          // Preserve occlusion throughout the fade so rear faces do not pop in.
          m.depthWrite = true;
          materials.current.push(m);
        }
      }
    });
    onReady('ready');
    return () => {
      media.removeEventListener('change', update);
      materials.current = [];
    };
  }, [onReady]);
  useEffect(
    () => () => {
      room.dispose();
      patches.forEach((g) => g.dispose());
      body.dispose();
    },
    [room, patches, body],
  );
  const frame = (
    { camera, gl, size }: RootState,
    delta: number,
    snap = false,
  ) => {
    // 링크 · Home 키처럼 스크롤이 한 번에 크게 건너뛰면 장면도 바로 맞춘다.
    // 아래 구역에서 '출력의 여정'으로 올라올 때 끝 장면부터 되감기지 않게 한다.
    // 장면 선택 버튼의 부드러운 스크롤은 한 프레임에 조금씩 움직여 그대로 따라간다.
    const jumped = Math.abs(progress.current - target.current) > JUMP;
    target.current = progress.current;
    eased.current = lerp(
      eased.current,
      progress.current,
      reduced.current || jumped || snap ? 1 : 1 - Math.exp(-delta * 8),
    );
    const p = eased.current,
      down = range(p, 0.27, 0.46),
      rise = range(p, 0.49, 0.68),
      fade = range(p, 0.73, 0.81),
      move = range(p, 0.85, 0.985);
    // 장비와 어두운 덮개가 같은 프레임의 보간 값으로 사라져야 밝게 번쩍이지 않는다.
    onDeviceOpacity(1 - fade);
    const plateOffset = p < 0.49 ? -4.02 * down : lerp(-4.02, 0, rise);
    if (plate.current) plate.current.position.y = plateOffset;
    if (device.current) {
      device.current.visible = fade < 0.999;
      setMaterialFade(materials.current, fade);
    }
    const baseScale = 1.22,
      modelScale = lerp(baseScale, 1.55, move),
      fullHeight = 2.75 * modelScale;
    const printCenter =
      UNDER_PLATE + plateOffset - 0.19 - (2.75 * baseScale) / 2;
    if (model.current) {
      model.current.visible = p > 0.47;
      model.current.scale.setScalar(modelScale);
      model.current.position.set(
        0,
        lerp(printCenter, 3.6, move) - fullHeight / 2,
        -0.1,
      );
      model.current.rotation.y = lerp(0, -0.17, move);
      printedMaterial.current!.clippingPlanes = fade > 0.99 ? [] : clip;
    }
    if (supports.current) {
      supports.current.visible = p > 0.47 && fade < 0.999;
      supports.current.position.y = plateOffset;
    }
    aimCamera(camera, size, p, move, { positions, desired, look });
    if (Math.abs(previous.current - p) > 0.002) {
      const canvas = gl.domElement;
      canvas.dataset.camera = camera.position
        .toArray()
        .map((v) => v.toFixed(3))
        .join(',');
      canvas.dataset.plate = (UNDER_PLATE + plateOffset).toFixed(3);
      canvas.dataset.printerOpacity = (1 - fade).toFixed(3);
      canvas.dataset.model = 'assembly-body.stl';
      canvas.dataset.scene = 'photo-depth-chamber';
      previous.current = p;
    }
  };
  useFrame((state, delta) => frame(state, delta));
  const get = useThree((state) => state.get);
  useEffect(() => {
    redrawRef.current = () => {
      const state = get();
      frame(state, 0, true);
      state.gl.render(state.scene, state.camera);
    };
    return () => {
      redrawRef.current = null;
    };
  });
  return (
    <>
      <group ref={device}>
        <mesh geometry={room}>
          <meshBasicMaterial
            ref={roomMaterial}
            map={textures.background}
            toneMapped={false}
            side={THREE.DoubleSide}
          />
        </mesh>
        <group ref={plate}>
          {patches.map((geometry) => (
            <mesh key={geometry.uuid} geometry={geometry}>
              <meshBasicMaterial
                map={textures.reference}
                toneMapped={false}
                side={THREE.DoubleSide}
              />
            </mesh>
          ))}
        </group>
        <group ref={supports}>
          {supportPoints.map((point) => {
            const tip = UNDER_PLATE - 0.19 - 2.75 * 1.22 + point.y * 1.22;
            const length = UNDER_PLATE - 0.02 - tip;
            return (
              <mesh
                // 지지대는 x·z 격자의 서로 다른 지점에서 내린 광선이라 x·z가 겹치지 않는다
                key={`${point.x},${point.z}`}
                position={[
                  point.x * 1.22,
                  tip + length / 2,
                  point.z * 1.22 - 0.1,
                ]}
              >
                <cylinderGeometry args={[0.012, 0.018, length, 8]} />
                <meshStandardMaterial
                  color="#bdc4cd"
                  metalness={0}
                  roughness={0.93}
                  clippingPlanes={clip}
                />
              </mesh>
            );
          })}
        </group>
      </group>
      <mesh ref={model} geometry={body} position={[0, -2, -0.1]}>
        <meshStandardMaterial
          ref={printedMaterial}
          color="#b0b5bc"
          metalness={0}
          roughness={0.96}
          side={THREE.DoubleSide}
          clippingPlanes={clip}
        />
      </mesh>
    </>
  );
}

class Boundary extends Component<
  { children: ReactNode; failed: () => void },
  { error: boolean }
> {
  state = { error: false };
  static getDerivedStateFromError() {
    return { error: true };
  }
  componentDidCatch() {
    this.props.failed();
  }
  render() {
    return this.state.error ? null : this.props.children;
  }
}

function supportsWebGL() {
  // Canvas의 대체 콘텐츠는 WebGL 컨텍스트 생성 결과를 알려 주지 않는다.
  const context = document.createElement('canvas').getContext?.('webgl2', {
    powerPreference: 'high-performance',
  });
  context?.getExtension('WEBGL_lose_context')?.loseContext();
  return Boolean(context);
}

export default function ChamberScene({
  progress,
  onReady,
  onDeviceOpacity,
}: Readonly<Props>) {
  const [webGLSupported] = useState(supportsWebGL);
  const container = useRef<HTMLDivElement>(null),
    [active, setActive] = useState(true),
    live = useRef(true),
    redrawRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!webGLSupported) {
      onReady('unsupported');
      return;
    }

    const observer = new IntersectionObserver((entries) => {
      live.current = entries[0].isIntersecting;
      setActive(live.current);
    });
    // 화면 밖에서 멈춘 장면은 마지막 그림(끝 장면)을 그대로 들고 있다.
    // 스크롤로 다시 보이면 그 프레임을 그리기 전에 지금 위치로 한 번 그려 옛 그림이 비치지 않게 한다.
    // 스크롤 처리 뒤 · 화면 그리기 전에 도는 requestAnimationFrame에서 그려 진행 값이 갱신된 뒤에 맞춘다.
    const resume = () => {
      const box = container.current?.getBoundingClientRect();
      if (live.current || !box || box.bottom <= 0 || box.top >= innerHeight)
        return;
      requestAnimationFrame(() => redrawRef.current?.());
    };
    if (container.current) observer.observe(container.current);
    addEventListener('scroll', resume, { passive: true });
    return () => {
      observer.disconnect();
      removeEventListener('scroll', resume);
    };
  }, [onReady, webGLSupported]);

  if (!webGLSupported) return null;

  return (
    <div
      ref={container}
      style={{ position: 'absolute', inset: 0 }}
      role="img"
      aria-label="실사 블루 챔버 장면. 스크롤하면 카메라가 연속적으로 움직이고 금속 플랫폼이 내려갔다 올라옵니다."
    >
      <Boundary failed={() => onReady('failed')}>
        <Canvas
          frameloop={active ? 'always' : 'never'}
          dpr={[1, 1.6]}
          camera={{ position: [0.9, 3.88, 13.1], fov: 34, near: 0.1, far: 80 }}
          gl={{
            antialias: true,
            alpha: false,
            powerPreference: 'high-performance',
          }}
          onCreated={({ gl }) => {
            gl.localClippingEnabled = true;
            gl.toneMapping = THREE.ACESFilmicToneMapping;
            gl.toneMappingExposure = 1;
          }}
          style={{ touchAction: 'pan-y' }}
        >
          <color attach="background" args={['#030711']} />
          <ambientLight intensity={0.65} />
          <hemisphereLight args={['#e1ecff', '#15213b', 1.2]} />
          <directionalLight
            position={[-3, 6, 8]}
            intensity={2.1}
            color="#e1ecff"
          />
          <directionalLight
            position={[5, 4, -2]}
            intensity={1.4}
            color="#429cff"
          />
          <Suspense fallback={null}>
            <Stage
              progress={progress}
              onReady={onReady}
              onDeviceOpacity={onDeviceOpacity}
              redrawRef={redrawRef}
            />
          </Suspense>
        </Canvas>
      </Boundary>
    </div>
  );
}
