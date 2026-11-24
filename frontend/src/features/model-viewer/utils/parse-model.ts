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

/**
 * OBJ · GLB의 여러 mesh를 하나로 합칩니다. MTL·텍스처 등 외부 파일은 요청하지 않습니다.
 * keepIndex면 모든 mesh가 색인(공유 정점)을 가질 때 색인을 그대로 둡니다. 말로 만든 결과(preview.glb)는
 * 정점을 공유하므로 풀었다가 다시 합치지 않고 바로 매끈한 법선을 계산합니다.
 */
function meshGeometry(root: Object3D, keepIndex = false): BufferGeometry {
  const parts: BufferGeometry[] = [];
  root.updateMatrixWorld(true);
  const meshes: Mesh[] = [];
  root.traverse((child) => {
    if (child instanceof Mesh) meshes.push(child);
  });
  const indexed =
    keepIndex &&
    meshes.length > 0 &&
    meshes.every((mesh) => mesh.geometry.index !== null);
  try {
    meshes.forEach((child) => {
      const source = child.geometry;
      const part =
        source.index && !indexed ? source.toNonIndexed() : source.clone();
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
    root.traverse(disposeObject);
  }
}

/** 원본 장면의 geometry · material · texture 자원을 회수합니다. */
function disposeObject(child: Object3D) {
  if ('geometry' in child && child.geometry instanceof BufferGeometry) {
    child.geometry.dispose();
  }
  if (!('material' in child)) return;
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

/** 색인 GLB의 이웃 법선 평균 횟수. 4회는 눈·코 같은 작은 모양의 음영까지 뭉개졌다 */
const GLB_NORMAL_SMOOTH_PASSES = 2;

/**
 * 이웃 정점의 법선을 passes번 평균낸다. 모양(정점 위치)은 그대로 두고, 복셀 격자에서 생긴
 * 잔 계단의 밝기 무늬만 화면에서 흐린다. 출력물의 잔 계단은 그대로다.
 */
function smoothIndexedNormals(geometry: BufferGeometry, passes: number) {
  const index = geometry.getIndex()!.array;
  const normal = geometry.getAttribute('normal');
  const count = normal.count;
  // 정점마다 이웃 목록(CSR). 두 면이 공유하는 변은 두 번 들어가 가중치가 된다
  const start = new Uint32Array(count + 1);
  for (const vertex of index) start[vertex + 1] += 2;
  for (let v = 0; v < count; v++) start[v + 1] += start[v];
  const fill = start.slice(0, count);
  const near = new Uint32Array(index.length * 2);
  for (let i = 0; i < index.length; i += 3) {
    const a = index[i];
    const b = index[i + 1];
    const c = index[i + 2];
    near[fill[a]++] = b;
    near[fill[a]++] = c;
    near[fill[b]++] = a;
    near[fill[b]++] = c;
    near[fill[c]++] = a;
    near[fill[c]++] = b;
  }
  let src = Float32Array.from(normal.array as ArrayLike<number>);
  let dst = new Float32Array(src.length);
  for (let pass = 0; pass < passes; pass++) {
    for (let v = 0; v < count; v++) {
      let x = src[v * 3];
      let y = src[v * 3 + 1];
      let z = src[v * 3 + 2];
      for (let k = start[v]; k < start[v + 1]; k++) {
        const u = near[k] * 3;
        x += src[u];
        y += src[u + 1];
        z += src[u + 2];
      }
      const length = Math.hypot(x, y, z) || 1;
      dst[v * 3] = x / length;
      dst[v * 3 + 1] = y / length;
      dst[v * 3 + 2] = z / length;
    }
    [src, dst] = [dst, src];
  }
  (normal.array as Float32Array).set(src);
  normal.needsUpdate = true;
}

/**
 * 파일의 Z축을 위로 세워 보일지. STL · OBJ는 출력 방향 계산(build-orientation)과 같이 Z가 높이이고,
 * GLB(말로 만든 결과 preview.glb)는 glTF 규격대로 Y가 위라 그대로 둔다 (S15P31D110-429)
 */
function isZUp(format: ViewerModel['format'], upAxis?: ViewerModel['upAxis']) {
  return upAxis === 'Z' || format !== 'glb';
}

/** 파일 형식에 맞는 로더로 읽어 하나의 geometry로 만듭니다. */
async function loadGeometry(
  buffer: ArrayBuffer,
  format: ViewerModel['format'],
): Promise<BufferGeometry> {
  if (format === 'stl') {
    const { STLLoader } = await import('three/addons/loaders/STLLoader.js');
    return new STLLoader().parse(buffer);
  }
  if (format === 'glb') {
    // 말로 만든 결과의 출력될 모습(preview.glb, 회색). 한 파일 안에 모두 들어 있어 외부 주소를 부르지 않는다
    const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
    const gltf = await new GLTFLoader().parseAsync(buffer, '');
    return meshGeometry(gltf.scene, true);
  }
  const { OBJLoader } = await import('three/addons/loaders/OBJLoader.js');
  return meshGeometry(new OBJLoader().parse(new TextDecoder().decode(buffer)));
}

/** 그릴 수 있는 삼각형 모양인지 확인하고 위치 · 색인을 돌려줍니다. 아니면 던집니다. */
function drawableAttributes(geometry: BufferGeometry) {
  const position = geometry.getAttribute('position');
  const index = geometry.getIndex();
  // 그리는 정점 수(삼각형 × 3). 색인이 있으면 색인 수가 같은 뜻이다
  const drawn = index ? index.count : (position?.count ?? 0);
  if (!position || drawn < 3 || drawn % 3 !== 0) {
    throw new Error('INVALID_MODEL');
  }
  if (drawn > MAX_VERTICES) throw new Error('MODEL_TOO_COMPLEX');
  if (index) {
    for (let i = 0; i < index.count; i++) {
      if (index.getX(i) >= position.count) throw new Error('INVALID_MODEL');
    }
  }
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
  return { position, index };
}

/**
 * 화면용 법선을 만듭니다. 새 geometry를 만들면 원래 것은 회수하고 새 것을 돌려줍니다.
 * vertexCount는 위치 정점 수입니다.
 */
function shadeGeometry(
  geometry: BufferGeometry,
  indexed: boolean,
  vertexCount: number,
): BufferGeometry {
  if (indexed) {
    // 이미 정점을 공유하는 GLB(말로 만든 결과): 병합 없이 이웃 면 법선을 섞고, 복셀 격자의
    // 잔 계단이 픽셀처럼 보이지 않게 이웃 법선을 더 평균낸다. 30° 꺾임은 살리지 않지만,
    // 말로 만든 결과는 복셀로 다시 만들어 날카로운 모서리가 거의 없다
    geometry.computeVertexNormals();
    smoothIndexedNormals(geometry, GLB_NORMAL_SMOOTH_PASSES);
    return geometry;
  }
  if (vertexCount < 450_000) {
    const smooth = mergeVertices(
      toCreasedNormals(geometry, Math.PI / 6),
      0.00002,
    );
    geometry.dispose();
    return smooth;
  }
  geometry.computeVertexNormals();
  return geometry;
}

/** 테스트 페이지와 같은 중심 이동·최대 길이 3 정규화. 치수 표시는 서버 값으로 따로 합니다. */
export async function parseModel(
  buffer: ArrayBuffer,
  format: ViewerModel['format'],
  upAxis?: ViewerModel['upAxis'],
): Promise<PreviewGeometry> {
  let geometry = await loadGeometry(buffer, format);
  const zUp = isZUp(format, upAxis);
  try {
    // 화면(Y-up)에서 파일의 Z축이 위로 서게 돌린다. 출력 파일·측정값은 바꾸지 않는다 (S15P31D110-429)
    if (zUp) geometry.rotateX(-Math.PI / 2);
    const { position, index } = drawableAttributes(geometry);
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
    geometry = shadeGeometry(geometry, index !== null, position.count);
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
