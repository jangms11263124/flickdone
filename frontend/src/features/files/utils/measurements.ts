import type { FileAnalysis } from '../api/files-api';

const oneDecimal = (value: number) => value.toFixed(1);

/**
 * 분석 측정값을 화면 문구로 (와이어프레임 02 "크기 (mm) 84.0 × 42.5 × 31.2 · 부피 38.2 cm³ · 표면적 212.4 cm²").
 * 서버 값은 mm · mm³ · mm²이고 화면은 cm³ · cm²로 보인다 (정의서 9.2). 아직 없으면 null
 */
export function describeMeasurements(analysis: FileAnalysis | undefined) {
  const box = analysis?.bboxMm;
  const volume = analysis?.volumeMm3;
  const area = analysis?.surfaceAreaMm2;
  return {
    size: box
      ? `${oneDecimal(box.x)} × ${oneDecimal(box.y)} × ${oneDecimal(box.z)}`
      : null,
    volume: volume == null ? null : `${oneDecimal(volume / 1000)} cm³`,
    surfaceArea: area == null ? null : `${oneDecimal(area / 100)} cm²`,
  };
}
