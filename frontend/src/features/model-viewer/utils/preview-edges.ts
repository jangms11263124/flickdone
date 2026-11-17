import { EdgesGeometry, type BufferGeometry } from 'three';

const edgesByGeometry = new WeakMap<BufferGeometry, EdgesGeometry>();

/** 법선 보정과 같은 45만 정점 작업량까지만 계산하고, 원본 비교 중에는 재사용한다. */
export function previewEdges(geometry: BufferGeometry): EdgesGeometry | null {
  const vertices =
    geometry.getIndex()?.count ?? geometry.getAttribute('position').count;
  if (vertices >= 450_000) return null;
  const cached = edgesByGeometry.get(geometry);
  if (cached) return cached;
  const edges = new EdgesGeometry(geometry, 30);
  edgesByGeometry.set(geometry, edges);
  const dispose = () => {
    edges.dispose();
    edgesByGeometry.delete(geometry);
    geometry.removeEventListener('dispose', dispose);
  };
  geometry.addEventListener('dispose', dispose);
  return edges;
}
