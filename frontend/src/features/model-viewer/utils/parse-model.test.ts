import { readFile } from 'node:fs/promises';
import { BufferGeometry, Vector3 } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseModel } from './parse-model';

const encode = (text: string) => new TextEncoder().encode(text).buffer;
const owned: BufferGeometry[] = [];
afterEach(() => {
  owned.splice(0).forEach((geometry) => geometry.dispose());
  vi.restoreAllMocks();
});

describe('실제 샘플 모델 파싱', () => {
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
      expect(box.getSize(new Vector3()).toArray()).toEqual([2, 3, 1]);
      expect(geometry.getIndex()!.count / 3).toBe(12);
      expect(geometry.getAttribute('normal').count).toBe(
        geometry.getAttribute('position').count,
      );
      expect(geometry.getAttribute('color')).toBeUndefined();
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
    expect(geometry.boundingBox!.getSize(new Vector3()).toArray()).toEqual([
      2, 2, 3,
    ]);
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
