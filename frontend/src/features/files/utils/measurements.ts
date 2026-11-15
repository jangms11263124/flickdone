import type { FileAnalysis } from '../api/files-api';
import type { LengthUnit } from './model-file';

const oneDecimal = (value: number) => value.toFixed(1);
const twoDecimals = (value: number) => value.toFixed(2);
const MM_PER_INCH = 25.4;

/**
 * 분석 측정값을 화면 문구로 (와이어프레임 02 "크기 (mm) 84.0 × 42.5 × 31.2 · 부피 38.2 cm³ · 표면적 212.4 cm²").
 * 서버 값은 mm · mm³ · mm²이고 화면은 cm³ · cm²로 보인다 (정의서 9.2). 아직 없으면 null.
 * unit이 INCH면 보이는 값만 inch · in³ · in²로 바꾼다. 파일 · 금액은 그대로다 (2026-11-13 QA 71번)
 */
export function describeMeasurements(
  analysis:
    | Partial<Pick<FileAnalysis, 'bboxMm' | 'volumeMm3' | 'surfaceAreaMm2'>>
    | undefined,
  unit: LengthUnit = 'MM',
) {
  const box = analysis?.bboxMm;
  const volume = analysis?.volumeMm3;
  const area = analysis?.surfaceAreaMm2;
  if (unit === 'INCH') {
    const inch = (mm: number) => twoDecimals(mm / MM_PER_INCH);
    return {
      size: box ? `${inch(box.x)} × ${inch(box.y)} × ${inch(box.z)}` : null,
      volume:
        volume == null ? null : `${twoDecimals(volume / MM_PER_INCH ** 3)} in³`,
      surfaceArea:
        area == null ? null : `${twoDecimals(area / MM_PER_INCH ** 2)} in²`,
    };
  }
  return {
    size: box
      ? `${oneDecimal(box.x)} × ${oneDecimal(box.y)} × ${oneDecimal(box.z)}`
      : null,
    volume: volume == null ? null : `${oneDecimal(volume / 1000)} cm³`,
    surfaceArea: area == null ? null : `${oneDecimal(area / 100)} cm²`,
  };
}
