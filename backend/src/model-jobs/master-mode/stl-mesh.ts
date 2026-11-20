/**
 * 마스터 모드 모델(mm STL)을 서버에서 읽는다. 관리자가 올린 STL로 화면 미리보기(preview.glb)를 만들고
 * 결과 카드에 쓸 크기·부피·삼각형 수·덩어리 수를 잰다. CPU 단계의 write_outputs(AI/nl3d_cpu/nl3d_cpu/stage.py)처럼
 * 같은 위치의 정점을 하나로 합쳐 색인을 두고, 화면 좌표(Y가 위)로 (x, z, -y)를 쓴다
 */

export type StlMesh = {
  /** 합친 정점 (x, y, z) mm, STL 좌표 그대로 */
  positions: Float32Array;
  /** 삼각형마다 정점 번호 3개 */
  indices: Uint32Array;
  triangleCount: number;
  bboxMm: { x: number; y: number; z: number };
  volumeMm3: number;
  /** 정점을 공유하는 삼각형끼리 이어진 덩어리 수 */
  components: number;
};

export class StlParseError extends Error {}

const BINARY_HEADER = 84;
const BINARY_TRIANGLE = 50;

/** 빈 삼각형(넓이 0)은 그대로 두되 삼각형이 하나도 없거나 좌표가 수가 아니면 거절한다 */
export function parseStl(buffer: Buffer): StlMesh {
  const raw = isBinary(buffer)
    ? binaryTriangles(buffer)
    : asciiTriangles(buffer);
  if (raw.length === 0 || raw.length % 9 !== 0)
    throw new StlParseError('삼각형이 없는 STL입니다');
  for (const value of raw)
    if (!Number.isFinite(value))
      throw new StlParseError('좌표가 올바르지 않은 STL입니다');
  return indexed(raw);
}

function isBinary(buffer: Buffer): boolean {
  if (buffer.length < BINARY_HEADER) return false;
  const count = buffer.readUInt32LE(80);
  return BINARY_HEADER + count * BINARY_TRIANGLE === buffer.length;
}

function binaryTriangles(buffer: Buffer): Float32Array {
  const count = buffer.readUInt32LE(80);
  const out = new Float32Array(count * 9);
  for (let t = 0; t < count; t++) {
    // 법선 12바이트를 건너뛰고 정점 3개
    const base = BINARY_HEADER + t * BINARY_TRIANGLE + 12;
    for (let i = 0; i < 9; i++)
      out[t * 9 + i] = buffer.readFloatLE(base + i * 4);
  }
  return out;
}

function asciiTriangles(buffer: Buffer): Float32Array {
  const text = buffer.toString('latin1');
  if (!/^\s*solid/i.test(text)) throw new StlParseError('STL 형식이 아닙니다');
  const values: number[] = [];
  const vertex = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/gi;
  for (const match of text.matchAll(vertex))
    values.push(Number(match[1]), Number(match[2]), Number(match[3]));
  return Float32Array.from(values);
}

/** 같은 float32 좌표의 정점을 합치고 크기·부피·덩어리 수를 잰다 */
function indexed(raw: Float32Array): StlMesh {
  const bits = new Uint32Array(raw.buffer, raw.byteOffset, raw.length);
  const lookup = new Map<string, number>();
  const positions: number[] = [];
  const indices = new Uint32Array(raw.length / 3);
  for (let v = 0; v < raw.length / 3; v++) {
    const key = `${bits[v * 3]},${bits[v * 3 + 1]},${bits[v * 3 + 2]}`;
    let index = lookup.get(key);
    if (index === undefined) {
      index = positions.length / 3;
      lookup.set(key, index);
      positions.push(raw[v * 3]!, raw[v * 3 + 1]!, raw[v * 3 + 2]!);
    }
    indices[v] = index;
  }
  const merged = Float32Array.from(positions);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < merged.length; i++) {
    const axis = i % 3;
    min[axis] = Math.min(min[axis]!, merged[i]!);
    max[axis] = Math.max(max[axis]!, merged[i]!);
  }
  const triangleCount = indices.length / 3;
  let volume = 0;
  for (let t = 0; t < triangleCount; t++) {
    const [a, b, c] = [0, 1, 2].map((k) => indices[t * 3 + k]! * 3);
    const [ax, ay, az] = [merged[a!]!, merged[a! + 1]!, merged[a! + 2]!];
    const [bx, by, bz] = [merged[b!]!, merged[b! + 1]!, merged[b! + 2]!];
    const [cx, cy, cz] = [merged[c!]!, merged[c! + 1]!, merged[c! + 2]!];
    volume +=
      (ax * (by * cz - bz * cy) +
        ay * (bz * cx - bx * cz) +
        az * (bx * cy - by * cx)) /
      6;
  }
  return {
    positions: merged,
    indices,
    triangleCount,
    bboxMm: {
      x: round(max[0]! - min[0]!),
      y: round(max[1]! - min[1]!),
      z: round(max[2]! - min[2]!),
    },
    volumeMm3: round(Math.abs(volume)),
    components: countComponents(merged.length / 3, indices),
  };
}

const round = (value: number) => Math.round(value * 1000) / 1000;

function countComponents(vertexCount: number, indices: Uint32Array): number {
  const parent = new Uint32Array(vertexCount);
  for (let i = 0; i < vertexCount; i++) parent[i] = i;
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]!]!;
      x = parent[x]!;
    }
    return x;
  };
  for (let i = 0; i < indices.length; i += 3) {
    const a = find(indices[i]!);
    for (const other of [indices[i + 1]!, indices[i + 2]!]) {
      const b = find(other);
      if (a !== b) parent[b] = a;
    }
  }
  const used = new Set<number>();
  for (const index of indices) used.add(find(index));
  return used.size;
}

/** 위치·색인만 든 GLB. 화면은 Y가 위라 STL (x, y, z)를 (x, z, -y)로 쓴다 */
export function toGlb(mesh: StlMesh): Buffer {
  const count = mesh.positions.length / 3;
  const view = new Float32Array(mesh.positions.length);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < count; v++) {
    const point = [
      mesh.positions[v * 3]!,
      mesh.positions[v * 3 + 2]!,
      -mesh.positions[v * 3 + 1]!,
    ];
    for (let axis = 0; axis < 3; axis++) {
      // float32로 저장한 값으로 경계를 적는다(glTF 검증기가 accessor min·max와 실제 값을 견준다)
      // + 0: -y에서 생긴 -0을 0으로 (경계 값이 -0으로 적히지 않게)
      const value = Math.fround(point[axis]!) + 0;
      view[v * 3 + axis] = value;
      min[axis] = Math.min(min[axis]!, value);
      max[axis] = Math.max(max[axis]!, value);
    }
  }
  const positionBytes = Buffer.from(
    view.buffer,
    view.byteOffset,
    view.byteLength,
  );
  const indexBytes = Buffer.from(
    mesh.indices.buffer,
    mesh.indices.byteOffset,
    mesh.indices.byteLength,
  );
  const binLength = pad4(positionBytes.length + indexBytes.length);
  const json = {
    asset: { version: '2.0', generator: 'orinu nl3d demo' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [
      { primitives: [{ attributes: { POSITION: 0 }, indices: 1, mode: 4 }] },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count,
        type: 'VEC3',
        min,
        max,
      },
      {
        bufferView: 1,
        componentType: 5125,
        count: mesh.indices.length,
        type: 'SCALAR',
      },
    ],
    bufferViews: [
      {
        buffer: 0,
        byteOffset: 0,
        byteLength: positionBytes.length,
        target: 34962,
      },
      {
        buffer: 0,
        byteOffset: positionBytes.length,
        byteLength: indexBytes.length,
        target: 34963,
      },
    ],
    buffers: [{ byteLength: binLength }],
  };
  const jsonText = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonChunk = Buffer.concat([
    jsonText,
    Buffer.alloc(pad4(jsonText.length) - jsonText.length, 0x20),
  ]);
  const binChunk = Buffer.concat([
    positionBytes,
    indexBytes,
    Buffer.alloc(binLength - positionBytes.length - indexBytes.length),
  ]);
  const header = Buffer.alloc(12);
  const total = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  header.writeUInt32LE(0x46546c67, 0); // glTF
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(total, 8);
  return Buffer.concat([
    header,
    chunkHeader(jsonChunk.length, 0x4e4f534a), // JSON
    jsonChunk,
    chunkHeader(binChunk.length, 0x004e4942), // BIN
    binChunk,
  ]);
}

const pad4 = (length: number) => Math.ceil(length / 4) * 4;

function chunkHeader(length: number, type: number): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32LE(length, 0);
  header.writeUInt32LE(type, 4);
  return header;
}
