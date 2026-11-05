import { BufferGeometry, Material, Mesh, Vector3 } from 'three';
import type { Object3D } from 'three';
import {
  mergeGeometries,
  mergeVertices,
} from 'three/addons/utils/BufferGeometryUtils.js';
import type { ViewerModel } from '../types';

export type PreviewGeometry = { geometry: BufferGeometry };
const MAX_VERTICES = 6_000_000;

/** OBJ의 여러 mesh를 하나로 합칩니다. MTL·텍스처 등 외부 파일은 요청하지 않습니다. */
function objGeometry(root: Object3D): BufferGeometry {
  const parts: BufferGeometry[] = [];
  root.updateMatrixWorld(true);
  try {
    root.traverse((child) => {
      if (!(child instanceof Mesh)) return;
      const source = child.geometry;
      const part = source.index ? source.toNonIndexed() : source.clone();
      parts.push(part);
      part.applyMatrix4(child.matrixWorld);
      for (const attribute of Object.keys(part.attributes)) {
        if (attribute !== 'position') part.deleteAttribute(attribute);
      }
    });
    if (!parts.length) throw new Error('EMPTY_MODEL');
    const merged = mergeGeometries(parts, false);
    if (!merged) throw new Error('INVALID_MODEL');
    return merged;
  } finally {
    parts.forEach((part) => part.dispose());
    // OBJLoader가 생성한 선·점도 화면에는 사용하지 않지만 자원은 회수합니다.
    root.traverse((child) => {
      if ('geometry' in child && child.geometry instanceof BufferGeometry) {
        child.geometry.dispose();
      }
      if ('material' in child) {
        const materials = Array.isArray(child.material)
          ? child.material
          : [child.material];
        for (const material of materials) {
          if (material instanceof Material) material.dispose();
        }
      }
    });
  }
}

/** 테스트 페이지와 같은 중심 이동·최대 길이 3 정규화. 치수 표시는 서버 값으로 따로 합니다. */
export async function parseModel(
  buffer: ArrayBuffer,
  format: ViewerModel['format'],
): Promise<PreviewGeometry> {
  let geometry: BufferGeometry;
  if (format === 'stl') {
    const { STLLoader } = await import('three/addons/loaders/STLLoader.js');
    geometry = new STLLoader().parse(buffer);
  } else {
    const { OBJLoader } = await import('three/addons/loaders/OBJLoader.js');
    geometry = objGeometry(
      new OBJLoader().parse(new TextDecoder().decode(buffer)),
    );
  }
  try {
    const position = geometry.getAttribute('position');
    if (!position || position.count < 3 || position.count % 3 !== 0) {
      throw new Error('INVALID_MODEL');
    }
    if (position.count > MAX_VERTICES) throw new Error('MODEL_TOO_COMPLEX');
    for (let index = 0; index < position.count; index++) {
      if (
        ![
          position.getX(index),
          position.getY(index),
          position.getZ(index),
        ].every(Number.isFinite)
      ) {
        throw new Error('INVALID_MODEL');
      }
    }
    geometry.computeBoundingBox();
    const size = geometry.boundingBox!.getSize(new Vector3());
    const longest = Math.max(size.x, size.y, size.z);
    if (!Number.isFinite(longest) || longest <= 0)
      throw new Error('INVALID_MODEL');
    geometry.center();
    geometry.scale(3 / longest, 3 / longest, 3 / longest);
    // OBJ·컬러 STL의 원래 색과 텍스처는 사용하지 않고 회색 레진 한 색으로 보입니다.
    for (const attribute of Object.keys(geometry.attributes)) {
      if (attribute !== 'position') geometry.deleteAttribute(attribute);
    }
    geometry.clearGroups();
    if (position.count < 450_000) {
      const smooth = mergeVertices(geometry, 0.00002);
      geometry.dispose();
      geometry = smooth;
    }
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    return { geometry };
  } catch (error) {
    geometry.dispose();
    throw error;
  }
}
