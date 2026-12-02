import { describe, expect, it } from 'vitest';
import {
  loaderParticles,
  loaderStageSeconds,
  loaderTetrahedron,
  mobileLoaderParticles,
  particlePosition,
} from './loader-particles';

describe('별 입자 로딩', () => {
  it('휴대폰에서도 원래 입자 중 일부로 세 도형의 모서리와 면을 함께 그린다', () => {
    expect(mobileLoaderParticles).toHaveLength(240);
    expect(new Set(mobileLoaderParticles).size).toBe(240);
    const selected = new Set(mobileLoaderParticles);
    const edgeIndices = loaderParticles.flatMap((particle, index) =>
      selected.has(particle) && index % 3 === 0 ? [index] : [],
    );
    expect(
      new Set(edgeIndices.map((index) => Math.floor(index / 3) % 6)).size,
    ).toBe(6);
    expect(
      new Set(edgeIndices.map((index) => Math.floor(index / 3) % 12)).size,
    ).toBe(12);
    expect(
      mobileLoaderParticles.every((particle) =>
        loaderParticles.includes(particle),
      ),
    ).toBe(true);
  });

  it('모든 도형 전환과 반복 경계에서 입자 위치가 연속된다', () => {
    for (const time of [1, 2, 3, 6].map(
      (stage) => stage * loaderStageSeconds,
    )) {
      for (const particle of loaderParticles) {
        const before = particlePosition(particle, time - 0.0001);
        const after = particlePosition(particle, time + 0.0001);
        expect(
          Math.hypot(...before.map((value, axis) => value - after[axis])),
        ).toBeLessThan(0.001);
      }
    }
  });

  it('반복 중 입자가 유한한 미리보기 영역 안에 머문다', () => {
    for (let time = 0; time <= loaderStageSeconds * 3; time += 0.25) {
      for (const particle of loaderParticles) {
        const point = particlePosition(particle, time);
        expect(point.every(Number.isFinite)).toBe(true);
        expect(Math.hypot(...point)).toBeLessThan(1.8);
      }
    }
  });

  it('정사면체의 여섯 모서리 길이가 같고 중심은 원점이다', () => {
    const edgeLengths = loaderTetrahedron.flatMap((point, index) =>
      loaderTetrahedron
        .slice(index + 1)
        .map((other) =>
          Math.hypot(...point.map((value, axis) => value - other[axis])),
        ),
    );
    expect(edgeLengths).toHaveLength(6);
    edgeLengths.forEach((length) => expect(length).toBeCloseTo(edgeLengths[0]));
    for (let axis = 0; axis < 3; axis++) {
      expect(
        loaderTetrahedron.reduce((sum, point) => sum + point[axis], 0),
      ).toBeCloseTo(0);
    }
  });

  it('흩어진 별이 납작한 원반 대신 높이와 깊이를 가진 공간에 떠 있다', () => {
    const points = loaderParticles.map((particle) =>
      particlePosition(particle, 0),
    );
    const spans = [0, 1, 2].map((axis) => {
      const values = points.map((point) => point[axis]);
      return Math.max(...values) - Math.min(...values);
    });
    spans.forEach((span) => expect(span).toBeGreaterThan(2));
    expect(Math.min(...spans) / Math.max(...spans)).toBeGreaterThan(0.8);
  });

  it('모이고 흩어지는 시작과 끝에서 속도가 튀지 않는다', () => {
    const delta = 0.0001;
    for (const particle of loaderParticles.filter(
      (_, index) => index % 20 === 0,
    )) {
      for (const boundary of [0.336, 1.008, 1.792, 2.968]) {
        const time = boundary + particle.delay;
        const before = particlePosition(particle, time - delta);
        const at = particlePosition(particle, time);
        const after = particlePosition(particle, time + delta);
        for (let axis = 0; axis < 3; axis++) {
          const incoming = (at[axis] - before[axis]) / delta;
          const outgoing = (after[axis] - at[axis]) / delta;
          expect(Math.abs(incoming - outgoing)).toBeLessThan(0.001);
        }
      }
    }
  });

  it('정지 화면은 정사면체이며 큐브와 구의 표면도 형성한다', () => {
    for (const particle of loaderParticles) {
      particlePosition(particle, loaderStageSeconds * 0.5).forEach(
        (value, axis) => {
          expect(value).toBeCloseTo(particle.targets[0][axis]);
        },
      );
      const cube = particlePosition(particle, loaderStageSeconds * 1.5);
      expect(Math.max(...cube.map(Math.abs))).toBeCloseTo(0.85);
      expect(
        Math.hypot(...particlePosition(particle, loaderStageSeconds * 2.5)),
      ).toBeCloseTo(1);
    }
  });
});
