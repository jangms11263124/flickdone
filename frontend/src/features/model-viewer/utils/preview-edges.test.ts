import {
  BoxGeometry,
  BufferGeometry,
  Float32BufferAttribute,
  Uint32BufferAttribute,
} from 'three';
import { describe, expect, it, vi } from 'vitest';
import { previewEdges } from './preview-edges';

describe('미리보기 모서리선', () => {
  it('처음 모양과 수정 모양을 번갈아 보아도 계산 결과를 재사용하고 원본 해제 시 함께 해제한다', () => {
    const original = new BoxGeometry();
    const modified = new BoxGeometry(2, 1, 1);
    const edges = previewEdges(original)!;
    const modifiedEdges = previewEdges(modified);
    expect(modifiedEdges).not.toBe(edges);
    const dispose = vi.spyOn(edges, 'dispose');
    expect(previewEdges(original)).toBe(edges);
    expect(previewEdges(modified)).toBe(modifiedEdges);
    original.dispose();
    original.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
    modified.dispose();
  });

  it.each([false, true])(
    '45만 정점 작업량 이상이면 모서리선을 계산하지 않는다 (인덱스 %s)',
    (indexed) => {
      const geometry = new BufferGeometry();
      geometry.setAttribute(
        'position',
        new Float32BufferAttribute(
          new Float32Array(indexed ? 9 : 450_000 * 3),
          3,
        ),
      );
      if (indexed)
        geometry.setIndex(
          new Uint32BufferAttribute(new Uint32Array(450_000), 1),
        );
      expect(previewEdges(geometry)).toBeNull();
      geometry.dispose();
    },
  );
});
