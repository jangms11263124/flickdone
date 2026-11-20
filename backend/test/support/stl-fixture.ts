/** 시험용 STL: 축에 맞춘 상자의 삼각형 12개와 바이너리 STL (단위·e2e 시험이 같이 쓴다) */
type Point = [number, number, number];

export function cubeTriangles(
  x: number,
  y: number,
  z: number,
  offsetX = 0,
): [Point, Point, Point][] {
  const p = (a: number, b: number, c: number): Point => [
    offsetX + a * x,
    b * y,
    c * z,
  ];
  const quads: [Point, Point, Point, Point][] = [
    [p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), p(1, 0, 0)], // 아래
    [p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)], // 위
    [p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1)], // 앞
    [p(0, 1, 0), p(0, 1, 1), p(1, 1, 1), p(1, 1, 0)], // 뒤
    [p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0)], // 왼쪽
    [p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1)], // 오른쪽
  ];
  return quads.flatMap(([a, b, c, d]) => [
    [a, b, c],
    [a, c, d],
  ]);
}

export function binaryStl(triangles: [Point, Point, Point][]): Buffer {
  const buffer = Buffer.alloc(84 + triangles.length * 50);
  buffer.writeUInt32LE(triangles.length, 80);
  triangles.forEach((triangle, t) => {
    const base = 84 + t * 50 + 12;
    triangle.flat().forEach((value, i) => {
      buffer.writeFloatLE(value, base + i * 4);
    });
  });
  return buffer;
}
