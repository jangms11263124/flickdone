// CPU 단계와 같은 좌표 변환으로 비대칭 의자의 STL(Z-up)·GLB(Y-up) 샘플을 만든다.
import { mkdir, writeFile } from 'node:fs/promises';
import { BoxGeometry, Mesh, MeshBasicMaterial } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';

const boxes = [
  [40, 36, 6, 0, 0, 30], // 좌판
  [40, 6, 38, 0, 15, 52], // 등받이
  ...[-15, 15].flatMap((x) => [-12, 12].map((y) => [6, 6, 28, x, y, 14])),
  [5, 30, 5, -17, 0, 44], // 한쪽에만 팔걸이를 두어 좌우·앞뒤를 구별한다.
];
const parts = boxes.map(([x, y, z, px, py, pz]) => {
  const part = new BoxGeometry(x, y, z).toNonIndexed();
  part.translate(px, py, pz);
  return part;
});
const geometry = mergeGeometries(parts);
if (!geometry) throw new Error('Sample geometry merge failed');
const material = new MeshBasicMaterial();
const stl = new STLExporter().parse(new Mesh(geometry, material), {
  binary: true,
});
const view = geometry.clone().rotateX(-Math.PI / 2);
view.computeBoundingBox();
const positions = view.getAttribute('position');
const bin = Buffer.from(positions.array.buffer);
const json = JSON.stringify({
  asset: { version: '2.0', generator: 'orinu orientation regression sample' },
  scene: 0,
  scenes: [{ nodes: [0] }],
  nodes: [{ mesh: 0 }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
  accessors: [
    {
      bufferView: 0,
      componentType: 5126,
      count: positions.count,
      type: 'VEC3',
      min: view.boundingBox.min.toArray(),
      max: view.boundingBox.max.toArray(),
    },
  ],
  bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bin.length }],
  buffers: [{ byteLength: bin.length }],
});
const jsonBytes = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4, ' '));
const header = Buffer.alloc(20);
header.writeUInt32LE(0x46546c67, 0);
header.writeUInt32LE(2, 4);
header.writeUInt32LE(28 + jsonBytes.length + bin.length, 8);
header.writeUInt32LE(jsonBytes.length, 12);
header.writeUInt32LE(0x4e4f534a, 16);
const binHeader = Buffer.alloc(8);
binHeader.writeUInt32LE(bin.length, 0);
binHeader.writeUInt32LE(0x004e4942, 4);
const directory = new URL('../public/samples/viewer/', import.meta.url);
await mkdir(directory, { recursive: true });
await writeFile(
  new URL('orientation-chair.stl', directory),
  Buffer.from(stl.buffer),
);
await writeFile(
  new URL('orientation-chair.glb', directory),
  Buffer.concat([header, jsonBytes, binHeader, bin]),
);
parts.forEach((part) => part.dispose());
geometry.dispose();
view.dispose();
material.dispose();
console.log('orientation-chair.stl / orientation-chair.glb 생성 완료');
