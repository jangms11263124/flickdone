import { parseStl, StlParseError, toGlb } from './stl-mesh';
import { binaryStl, cubeTriangles } from '../../../test/support/stl-fixture';

describe('시연 모델 STL 읽기', () => {
  it('바이너리 STL: 같은 자리의 정점을 합치고 크기 · 부피 · 덩어리 수를 잰다', () => {
    const mesh = parseStl(binaryStl(cubeTriangles(40, 20, 10)));
    expect(mesh.triangleCount).toBe(12);
    expect(mesh.positions.length / 3).toBe(8);
    expect(mesh.bboxMm).toEqual({ x: 40, y: 20, z: 10 });
    expect(mesh.volumeMm3).toBe(8000);
    expect(mesh.components).toBe(1);
  });

  it('떨어진 상자 둘은 덩어리 2개', () => {
    const mesh = parseStl(
      binaryStl([...cubeTriangles(10, 10, 10), ...cubeTriangles(5, 5, 5, 20)]),
    );
    expect(mesh.components).toBe(2);
    expect(mesh.bboxMm).toEqual({ x: 25, y: 10, z: 10 });
  });

  it('ASCII STL도 읽는다', () => {
    const facets = cubeTriangles(10, 10, 10)
      .map(
        (t) =>
          `facet normal 0 0 0\nouter loop\n${t
            .map((v) => `vertex ${v.join(' ')}`)
            .join('\n')}\nendloop\nendfacet`,
      )
      .join('\n');
    const mesh = parseStl(Buffer.from(`solid box\n${facets}\nendsolid box\n`));
    expect(mesh.triangleCount).toBe(12);
    expect(mesh.volumeMm3).toBe(1000);
  });

  it('STL이 아니거나 삼각형이 없으면 거절한다', () => {
    expect(() => parseStl(Buffer.from('hello'))).toThrow(StlParseError);
    expect(() => parseStl(binaryStl([]))).toThrow(StlParseError);
  });

  it('GLB: 헤더 · 청크 길이가 맞고, 화면 좌표(Y가 위)로 바꿔 쓴다', () => {
    const mesh = parseStl(binaryStl(cubeTriangles(40, 20, 10)));
    const glb = toGlb(mesh);
    expect(glb.readUInt32LE(0)).toBe(0x46546c67);
    expect(glb.readUInt32LE(4)).toBe(2);
    expect(glb.readUInt32LE(8)).toBe(glb.length);
    const jsonLength = glb.readUInt32LE(12);
    expect(jsonLength % 4).toBe(0);
    const json = JSON.parse(
      glb.subarray(20, 20 + jsonLength).toString('utf8'),
    ) as {
      accessors: { count: number; min?: number[]; max?: number[] }[];
      buffers: { byteLength: number }[];
    };
    // STL (x 40, y 20, z 10) → 화면 (x 40, 위 10, 앞뒤 20)
    expect(json.accessors[0]).toMatchObject({
      count: 8,
      min: [0, 0, -20],
      max: [40, 10, 0],
    });
    expect(json.accessors[1]?.count).toBe(36);
    const binLength = glb.readUInt32LE(20 + jsonLength);
    expect(binLength).toBe(json.buffers[0]?.byteLength);
    expect(20 + jsonLength + 8 + binLength).toBe(glb.length);
  });
});
