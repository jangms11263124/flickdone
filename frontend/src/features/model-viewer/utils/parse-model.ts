import {
  BufferGeometry,
  Material,
  Matrix4,
  Mesh,
  Texture,
  Vector3,
} from 'three';
import type { Object3D } from 'three';
import {
  mergeGeometries,
  mergeVertices,
  toCreasedNormals,
} from 'three/addons/utils/BufferGeometryUtils.js';
import type { ViewerModel } from '../types';

export type PreviewGeometry = {
  geometry: BufferGeometry;
  /** 정규화 전 파일 좌표의 크기(파일 단위). 서버 치수가 없을 때 고른 단위로 바닥 눈금을 깐다 (S15P31D110-370) */
  sourceSize: { x: number; y: number; z: number };
  /** 정규화 전 파일 좌표를 그린 모양의 좌표로 바꾸는 행렬 (모델 위 점 표시용, S15P31D110-427) */
  sourceToScene: Matrix4;
};
const MAX_VERTICES = 6_000_000;

/** OBJ · GLB의 여러 mesh를 하나로 합칩니다. MTL·텍스처 등 외부 파일은 요청하지 않습니다. */
function meshGeometry(root: Object3D): BufferGeometry {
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
          if (!(material instanceof Material)) continue;
          // GLB에 텍스처가 들어 있어도 쓰지 않으므로 함께 회수한다
          for (const value of Object.values(material)) {
            if (value instanceof Texture) value.dispose();
          }
          material.dispose();
        }
      }
    });
  }
}

/**
 * 파일의 Z축을 위로 세워 보일지. STL · OBJ는 출력 방향 계산(build-orientation)과 같이 Z가 높이이고,
 * GLB(말로 만든 결과 preview.glb)는 glTF 규격대로 Y가 위라 그대로 둔다 (S15P31D110-429)
 */
function isZUp(format: ViewerModel['format'], upAxis?: ViewerModel['upAxis']) {
  return upAxis === 'Z' || format !== 'glb';
}

/** 테스트 페이지와 같은 중심 이동·최대 길이 3 정규화. 치수 표시는 서버 값으로 따로 합니다. */
export async function parseModel(
  buffer: ArrayBuffer,
  format: ViewerModel['format'],
  upAxis?: ViewerModel['upAxis'],
): Promise<PreviewGeometry> {
  let geometry: BufferGeometry;
  if (format === 'stl') {
    const { STLLoader } = await import('three/addons/loaders/STLLoader.js');
    geometry = new STLLoader().parse(buffer);
  } else if (format === 'glb') {
    // 말로 만든 결과의 출력될 모습(preview.glb, 회색). 한 파일 안에 모두 들어 있어 외부 주소를 부르지 않는다
    const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
    const gltf = await new GLTFLoader().parseAsync(buffer, '');
    geometry = meshGeometry(gltf.scene);
  } else {
    const { OBJLoader } = await import('three/addons/loaders/OBJLoader.js');
    geometry = meshGeometry(
      new OBJLoader().parse(new TextDecoder().decode(buffer)),
    );
  }
  const zUp = isZUp(format, upAxis);
  try {
    // 화면(Y-up)에서 파일의 Z축이 위로 서게 돌린다. 출력 파일·측정값은 바꾸지 않는다 (S15P31D110-429)
    if (zUp) geometry.rotateX(-Math.PI / 2);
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
    const center = geometry.boundingBox!.getCenter(new Vector3());
    const scale = 3 / longest;
    geometry.center();
    geometry.scale(scale, scale, scale);
    // 파일 좌표 → 화면 좌표. 모양과 같은 회전 · 중심 이동 · 축소를 점(ViewerMarker)에도 적용한다
    const sourceToScene = new Matrix4()
      .makeScale(scale, scale, scale)
      .multiply(new Matrix4().makeTranslation(-center.x, -center.y, -center.z));
    if (zUp) sourceToScene.multiply(new Matrix4().makeRotationX(-Math.PI / 2));
    // OBJ·컬러 STL의 원래 색과 텍스처는 사용하지 않고 회색 레진 한 색으로 보입니다.
    for (const attribute of Object.keys(geometry.attributes)) {
      if (attribute !== 'position') geometry.deleteAttribute(attribute);
    }
    geometry.clearGroups();
    if (position.count < 450_000) {
      const smooth = mergeVertices(
        toCreasedNormals(geometry, Math.PI / 6),
        0.00002,
      );
      geometry.dispose();
      geometry = smooth;
    } else {
      geometry.computeVertexNormals();
    }
    geometry.computeBoundingSphere();
    return {
      geometry,
      sourceSize: { x: size.x, y: size.y, z: size.z },
      sourceToScene,
    };
  } catch (error) {
    geometry.dispose();
    throw error;
  }
}
