type Point = readonly [number, number, number];
type Particle = Readonly<{
  targets: readonly Point[];
  cloud: Point;
  phase: number;
  delay: number;
  size: number;
  brightness: number;
  glow: boolean;
}>;

// 환경과 재렌더링에 관계없이 같은 별 분포를 사용한다.
function random(index: number, salt: number) {
  const value = Math.sin(index * 127.1 + salt * 311.7) * 43758.5453;
  return value - Math.floor(value);
}

const tetrahedronRadius = 1.25;
// 원점 중심의 정사면체. 모든 꼭짓점의 외접 반지름과 여섯 모서리 길이가 같다.
export const loaderTetrahedron: readonly Point[] = [
  [0, tetrahedronRadius, 0],
  [
    -Math.sqrt(2 / 3) * tetrahedronRadius,
    -tetrahedronRadius / 3,
    (Math.sqrt(2) / 3) * tetrahedronRadius,
  ],
  [
    Math.sqrt(2 / 3) * tetrahedronRadius,
    -tetrahedronRadius / 3,
    (Math.sqrt(2) / 3) * tetrahedronRadius,
  ],
  [0, -tetrahedronRadius / 3, (-2 * Math.sqrt(2) * tetrahedronRadius) / 3],
];
const edges = [
  [0, 1],
  [0, 2],
  [0, 3],
  [1, 2],
  [1, 3],
  [2, 3],
] as const;
const faces = [
  [0, 1, 2],
  [0, 1, 3],
  [0, 2, 3],
  [1, 2, 3],
] as const;

function mix(a: Point, b: Point, amount: number): Point {
  return [
    a[0] + (b[0] - a[0]) * amount,
    a[1] + (b[1] - a[1]) * amount,
    a[2] + (b[2] - a[2]) * amount,
  ];
}

function tetrahedron(index: number): Point {
  const u = random(index, 1);
  if (index % 3 === 0) {
    const edge = edges[Math.floor(index / 3) % edges.length];
    return mix(loaderTetrahedron[edge[0]], loaderTetrahedron[edge[1]], u);
  }
  const face = faces[index % faces.length];
  return mix(
    loaderTetrahedron[face[0]],
    mix(
      loaderTetrahedron[face[1]],
      loaderTetrahedron[face[2]],
      random(index, 2),
    ),
    Math.sqrt(u),
  );
}

function cube(index: number): Point {
  const axis = Math.floor(index / 3) % 3;
  const point: [number, number, number] = [
    random(index, 3) * 1.7 - 0.85,
    random(index, 4) * 1.7 - 0.85,
    random(index, 5) * 1.7 - 0.85,
  ];
  point[axis] = Math.floor(index / 9) % 2 ? 0.85 : -0.85;
  if (index % 3 === 0) {
    // 가장자리 12개에 별을 더 모아 회전 중에도 실루엣을 읽을 수 있게 한다.
    const edge = Math.floor(index / 3) % 12;
    const free = Math.floor(edge / 4);
    point[(free + 1) % 3] = edge % 2 ? 0.85 : -0.85;
    point[(free + 2) % 3] = Math.floor(edge / 2) % 2 ? 0.85 : -0.85;
    point[free] = random(index, 10) * 1.7 - 0.85;
  }
  return point;
}

export const loaderParticles: readonly Particle[] = Array.from(
  { length: 720 },
  (_, index) => {
    const y = 1 - 2 * ((index + 0.5) / 720);
    const radius = Math.sqrt(1 - y * y);
    const angle = index * Math.PI * (3 - Math.sqrt(5));
    const sphere: Point = [
      Math.cos(angle) * radius,
      y,
      Math.sin(angle) * radius,
    ];
    const cloudRadius = 0.3 + Math.cbrt(random(index, 6)) * 1.05;
    const cloud: Point = [
      sphere[0] * cloudRadius,
      sphere[1] * cloudRadius,
      sphere[2] * cloudRadius,
    ];
    return {
      targets: [tetrahedron(index), cube(index), sphere],
      cloud,
      phase: random(index, 7) * Math.PI * 2,
      delay: random(index, 11) * 0.126,
      size: 0.65 + random(index, 8) * 0.55,
      brightness: 0.7 + random(index, 9) * 0.3,
      glow: index % 17 === 0,
    };
  },
);

// 세 개씩 묶어 하나를 고른다. 단순히 매 세 번째 별만 고르면 특정 모서리만 남는다.
export const mobileLoaderParticles = Array.from(
  { length: 240 },
  (_, index) => loaderParticles[index * 3 + Math.floor(random(index, 12) * 3)],
);

function smooth(value: number) {
  const x = Math.max(0, Math.min(1, value));
  // 시작과 끝에서 속도 · 가속도가 모두 0인 ease-in-out.
  return x * x * x * (x * (x * 6 - 15) + 10);
}

export const loaderStageSeconds = 3.3;

/** 모이는 속도는 유지하고 흩어지는 구간만 길게 둔다. 9.9초마다 세 도형을 한 번씩 보인다. */
export function particlePosition(particle: Particle, seconds: number): Point {
  const stage = Math.floor(seconds / loaderStageSeconds) % 3;
  const stageTime = seconds % loaderStageSeconds;
  // 기존 모임 0.672초 · 도형 유지 시간은 그대로 두고, 흩어짐만 0.672 → 1.176초로 늘린다.
  const assembly =
    smooth((stageTime - 0.336 - particle.delay) / 0.672) *
    (1 - smooth((stageTime - 1.792 - particle.delay) / 1.176));
  // 원반 궤도 대신 높이와 깊이가 있는 입체 분포에서 별마다 조금씩 떠다닌다.
  const phase = particle.phase;
  const cloud: Point = [
    particle.cloud[0] + Math.sin(phase + seconds * 1.05) * 0.12,
    particle.cloud[1] + Math.sin(phase * 1.7 + seconds * 0.825) * 0.12,
    particle.cloud[2] + Math.cos(phase * 1.3 + seconds * 0.975) * 0.12,
  ];
  const point = mix(cloud, particle.targets[stage], assembly);
  // 한꺼번에 직선으로 빨려들지 않도록 전환 중에만 작은 곡선을 더한다.
  const arc = Math.sin(assembly * Math.PI) * 0.16;
  return [
    point[0] + Math.sin(phase) * arc,
    point[1] + Math.cos(phase * 1.7) * arc,
    point[2] + Math.cos(phase) * arc,
  ];
}
