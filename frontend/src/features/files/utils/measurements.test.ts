import { describe, expect, it } from 'vitest';
import type { FileAnalysis } from '../api/files-api';
import { describeMeasurements } from './measurements';

describe('describeMeasurements', () => {
  it('mm 값을 크기 · cm³ · cm²로', () => {
    const analysis = {
      bboxMm: { x: 84, y: 42.54, z: 31.2 },
      volumeMm3: 38_200,
      surfaceAreaMm2: 21_240,
    } as FileAnalysis;

    expect(describeMeasurements(analysis)).toEqual({
      size: '84.0 × 42.5 × 31.2',
      volume: '38.2 cm³',
      surfaceArea: '212.4 cm²',
    });
  });

  it('아직 없는 값은 null (0은 그대로 보인다)', () => {
    expect(describeMeasurements(undefined)).toEqual({
      size: null,
      volume: null,
      surfaceArea: null,
    });
    expect(
      describeMeasurements({
        bboxMm: null,
        volumeMm3: 0,
        surfaceAreaMm2: null,
      } as FileAnalysis).volume,
    ).toBe('0.0 cm³');
  });
});
