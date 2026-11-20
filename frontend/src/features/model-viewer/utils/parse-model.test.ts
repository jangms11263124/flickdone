import { readFile } from 'node:fs/promises';
import { BufferGeometry, Vector3 } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseModel } from './parse-model';

const encode = (text: string) => new TextEncoder().encode(text).buffer;

/** 삼각형 mesh만 담은 최소 GLB (JSON 덩어리 + BIN 덩어리). indices가 있으면 색인(공유 정점) mesh */
function glb(
  meshes: { positions: number[]; translation: number[]; indices?: number[] }[],
) {
  const floats = meshes.flatMap((mesh) => mesh.positions);
  const indices = meshes.flatMap((mesh) => mesh.indices ?? []);
  const bin = new ArrayBuffer((floats.length + indices.length) * 4);
  new Float32Array(bin, 0, floats.length).set(floats);
  new Uint32Array(bin, floats.length * 4, indices.length).set(indices);
  let offset = 0;
  const views = meshes.map((mesh) => {
    const byteLength = mesh.positions.length * 4;
    const view = { buffer: 0, byteOffset: offset, byteLength };
    offset += byteLength;
    return view;
  });
  const indexViews: Record<number, number> = {};
  const indexAccessors: object[] = [];
  meshes.forEach((mesh, index) => {
    if (!mesh.indices) return;
    const byteLength = mesh.indices.length * 4;
    views.push({ buffer: 0, byteOffset: offset, byteLength });
    offset += byteLength;
    indexViews[index] = meshes.length + indexAccessors.length;
    indexAccessors.push({
      bufferView: views.length - 1,
      componentType: 5125,
      count: mesh.indices.length,
      type: 'SCALAR',
    });
  });
  const json = JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: meshes.map((_, index) => index) }],
    nodes: meshes.map((mesh, index) => ({
      mesh: index,
      translation: mesh.translation,
    })),
    meshes: meshes.map((_, index) => ({
      primitives: [
        {
          attributes: { POSITION: index },
          ...(index in indexViews ? { indices: indexViews[index] } : {}),
        },
      ],
    })),
    accessors: [
      ...meshes.map((mesh, index) => {
        const axis = (n: number) =>
          mesh.positions.filter((_, i) => i % 3 === n);
        return {
          bufferView: index,
          componentType: 5126,
          count: mesh.positions.length / 3,
          type: 'VEC3',
          min: [0, 1, 2].map((n) => Math.min(...axis(n))),
          max: [0, 1, 2].map((n) => Math.max(...axis(n))),
        };
      }),
      ...indexAccessors,
    ],
    bufferViews: views,
    buffers: [{ byteLength: bin.byteLength }],
  });
  const jsonBytes = new TextEncoder().encode(
    json.padEnd(Math.ceil(json.length / 4) * 4, ' '),
  );
  const total = 12 + 8 + jsonBytes.byteLength + 8 + bin.byteLength;
  const out = new ArrayBuffer(total);
  const data = new DataView(out);
  data.setUint32(0, 0x46546c67, true);
  data.setUint32(4, 2, true);
  data.setUint32(8, total, true);
  data.setUint32(12, jsonBytes.byteLength, true);
  data.setUint32(16, 0x4e4f534a, true);
  new Uint8Array(out, 20).set(jsonBytes);
  const binStart = 20 + jsonBytes.byteLength;
  data.setUint32(binStart, bin.byteLength, true);
  data.setUint32(binStart + 4, 0x004e4942, true);
  new Uint8Array(out, binStart + 8).set(new Uint8Array(bin));
  return out;
}
const owned: BufferGeometry[] = [];
afterEach(() => {
  owned.splice(0).forEach((geometry) => geometry.dispose());
  vi.restoreAllMocks();
});

describe('실제 샘플 모델 파싱', () => {
  it('완만하게 이어지는 면은 부드러운 법선을 공유한다', async () => {
    const model = encode(
      'v 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 -1 0.1\nf 1 2 3\nf 2 1 4',
    );
    const { geometry } = await parseModel(model, 'obj');
    owned.push(geometry);
    expect(geometry.getAttribute('position').count).toBe(4);
    expect(geometry.getIndex()!.count).toBe(6);
  });

  it.each(['stl', 'obj'] as const)(
    '%s의 비율·중심을 유지하고 최대 길이만 3으로 맞춘다',
    async (format) => {
      const bytes = await readFile(
        new URL(
          `../../../../public/samples/viewer/block.${format}`,
          import.meta.url,
        ),
      );
      const { geometry } = await parseModel(
        Uint8Array.from(bytes).buffer,
        format,
      );
      owned.push(geometry);
      geometry.computeBoundingBox();
      const box = geometry.boundingBox!;
      expect(box.getCenter(new Vector3()).length()).toBeCloseTo(0);
      // 파일 크기 (2, 3, 1)의 Z축이 화면 위(Y)로 선다 (S15P31D110-429)
      expect(
        box
          .getSize(new Vector3())
          .toArray()
          .map((value) => +value.toFixed(6)),
      ).toEqual([2, 1, 3]);
      expect(geometry.getIndex()!.count / 3).toBe(12);
      expect(geometry.getAttribute('normal').count).toBe(
        geometry.getAttribute('position').count,
      );
      expect(geometry.getAttribute('color')).toBeUndefined();
      // 직육면체의 모서리에서 이웃한 면의 법선을 섞지 않는다.
      const normals = geometry.getAttribute('normal');
      for (let i = 0; i < normals.count; i++) {
        const normal = new Vector3().fromBufferAttribute(normals, i);
        expect(Math.max(...normal.toArray().map(Math.abs))).toBeCloseTo(1);
      }
    },
  );

  it('solid로 시작하는 binary STL도 형식을 잘못 판정하지 않는다', async () => {
    const bytes = new ArrayBuffer(134);
    new Uint8Array(bytes).set(new TextEncoder().encode('solid binary example'));
    const data = new DataView(bytes);
    data.setUint32(80, 1, true);
    [0, 0, 0, 20, 0, 0, 0, 30, 0].forEach((value, index) =>
      data.setFloat32(96 + index * 4, value, true),
    );
    const { geometry } = await parseModel(bytes, 'stl');
    owned.push(geometry);
    expect(geometry.getAttribute('position').count).toBe(3);
    expect(geometry.boundingSphere?.radius).toBeGreaterThan(0);
  });

  it('OBJ의 여러 오브젝트·음수 인덱스·다각형을 함께 표시한다', async () => {
    const source =
      'o one\nv 0 0 0\nv 2 0 0\nv 2 2 0\nv 0 2 0\nf -4 -3 -2 -1\no two\nv 0 0 3\nv 2 0 3\nv 0 2 3\nf -3 -2 -1';
    const { geometry } = await parseModel(encode(source), 'obj');
    owned.push(geometry);
    expect(geometry.getIndex()!.count / 3).toBe(3);
    geometry.computeBoundingBox();
    // 파일 크기 (2, 2, 3)의 Z축이 화면 위(Y)로 선다
    expect(
      geometry
        .boundingBox!.getSize(new Vector3())
        .toArray()
        .map((value) => +value.toFixed(6)),
    ).toEqual([2, 3, 2]);
  });

  it('GLB(말로 만든 결과)의 여러 mesh를 위치 그대로 합친다', async () => {
    const { geometry } = await parseModel(
      glb([
        { positions: [0, 0, 0, 2, 0, 0, 0, 2, 0], translation: [0, 0, 0] },
        { positions: [0, 0, 0, 2, 0, 0, 0, 2, 0], translation: [0, 0, 4] },
      ]),
      'glb',
    );
    owned.push(geometry);
    geometry.computeBoundingBox();
    const size = geometry.boundingBox!.getSize(new Vector3());
    // 가장 긴 변(z 4)을 3으로 맞춘다
    expect(size.toArray().map((value) => +value.toFixed(3))).toEqual([
      1.5, 1.5, 3,
    ]);
    expect(geometry.getAttribute('color')).toBeUndefined();
  });

  it('정점을 공유하는 GLB는 색인을 그대로 두고 이웃 법선을 두 번 평균낸다', async () => {
    // 공유 모서리(정점 0·1)를 따라 90° 접힌 두 삼각형
    const { geometry } = await parseModel(
      glb([
        {
          positions: [0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2],
          indices: [0, 1, 2, 1, 0, 3],
          translation: [0, 0, 0],
        },
      ]),
      'glb',
    );
    owned.push(geometry);
    expect(geometry.getAttribute('position').count).toBe(4);
    expect(geometry.getIndex()!.count).toBe(6);
    const normals = geometry.getAttribute('normal');
    expect(normals.count).toBe(4);
    // 공유 정점은 두 면(+z, +y) 법선의 중간. 공유하지 않는 정점(+z 면)도 이웃 평균으로
    // 공유 모서리 쪽으로 기운다: (0,0,1) → 1회 (0,0.505,0.863) → 2회 (0,0.645,0.765)
    const shared = new Vector3().fromBufferAttribute(normals, 0);
    expect(shared.toArray().map((value) => +value.toFixed(3))).toEqual([
      0, 0.707, 0.707,
    ]);
    const own = new Vector3().fromBufferAttribute(normals, 2);
    expect(own.toArray().map((value) => +value.toFixed(3))).toEqual([
      0, 0.645, 0.765,
    ]);
  });

  it('GLB 색인이 정점 범위를 벗어나면 거절한다', async () => {
    await expect(
      parseModel(
        glb([
          {
            positions: [0, 0, 0, 2, 0, 0, 0, 2, 0],
            indices: [0, 1, 5],
            translation: [0, 0, 0],
          },
        ]),
        'glb',
      ),
    ).rejects.toThrow('INVALID_MODEL');
  });

  it('GLB가 아니면 거절한다', async () => {
    await expect(parseModel(encode('not a glb'), 'glb')).rejects.toThrow();
  });

  it('모델 제작 결과의 Z-up STL을 Y-up GLB와 같은 방향으로 표시한다', async () => {
    const stl = encode(
      'solid asymmetric\nfacet normal 0 -3 1\nouter loop\nvertex 0 0 0\nvertex 20 0 0\nvertex 0 10 30\nendloop\nendfacet\nendsolid asymmetric',
    );
    const preview = await parseModel(
      glb([
        {
          positions: [0, 0, 0, 20, 0, 0, 0, 30, -10],
          translation: [0, 0, 0],
        },
      ]),
      'glb',
    );
    const quote = await parseModel(stl, 'stl', 'Z');
    const upload = await parseModel(stl, 'stl');
    owned.push(preview.geometry, quote.geometry, upload.geometry);
    for (const attribute of ['position', 'normal']) {
      const expected = preview.geometry.getAttribute(attribute).array;
      const actual = quote.geometry.getAttribute(attribute).array;
      expect(actual.length).toBe(expected.length);
      expected.forEach((value, index) =>
        expect(actual[index]).toBeCloseTo(value, 6),
      );
    }
    expect(
      quote.geometry.boundingBox!.getSize(new Vector3()).toArray(),
    ).toEqual([2, 3, 1]);
    // 위쪽 축을 명시하지 않은 업로드 STL도 Z축을 위로 세운다 (S15P31D110-429)
    expect(
      upload.geometry.boundingBox!.getSize(new Vector3()).toArray(),
    ).toEqual([2, 3, 1]);
  });

  it.each([
    ['면 없음', 'v 0 0 0\nv 1 1 1'],
    ['선만 있음', 'v 0 0 0\nv 1 1 1\nl 1 2'],
    ['숫자가 아닌 좌표', 'v NaN 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3'],
    ['크기 없음', 'v 0 0 0\nf 1 1 1'],
  ])('%s인 파일을 거절하고 생성한 geometry를 정리한다', async (_, source) => {
    const dispose = vi.spyOn(BufferGeometry.prototype, 'dispose');
    await expect(parseModel(encode(source), 'obj')).rejects.toThrow();
    expect(dispose).toHaveBeenCalled();
  });
});

describe('파일 좌표 → 화면 좌표 (모델 위 점 표시, S15P31D110-427)', () => {
  const stl = encode(
    'solid offset\nfacet normal 0 0 1\nouter loop\nvertex 100 50 10\nvertex 140 50 10\nvertex 100 70 30\nendloop\nendfacet\nendsolid offset',
  );
  const vertex = (geometry: BufferGeometry, index: number) =>
    new Vector3().fromBufferAttribute(geometry.getAttribute('position'), index);

  it.each([
    ['stl', stl, undefined],
    ['stl', stl, 'Z'],
    [
      'obj',
      encode('v 100 50 10\nv 140 50 10\nv 100 70 30\nf 1 2 3'),
      undefined,
    ],
  ] as const)(
    '%s 위쪽 축 %s: 파일 꼭짓점이 그린 모양의 같은 꼭짓점으로 옮겨진다',
    async (format, source, upAxis) => {
      const parsed = await parseModel(source, format, upAxis);
      owned.push(parsed.geometry);
      const sources = [
        [100, 50, 10],
        [140, 50, 10],
        [100, 70, 30],
      ] as const;
      const drawn = [0, 1, 2].map((index) => vertex(parsed.geometry, index));
      for (const source of sources) {
        const scene = new Vector3(...source).applyMatrix4(parsed.sourceToScene);
        expect(drawn.some((point) => point.distanceTo(scene) < 1e-5)).toBe(
          true,
        );
      }
    },
  );
});
