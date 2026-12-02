import { cn } from '@/lib/utils';

/** 치수 칸 하나 ("크기 (mm)" · "26.1 × 22.4 × 40.0") */
export type Measurement = { term: string; value: string };

const MEASUREMENT_COLUMNS = [
  '',
  'grid-cols-1',
  'grid-cols-2',
  'grid-cols-2 sm:grid-cols-3',
];

/**
 * 모델 칸 아래 치수 (와이어프레임 GenResult · EditUploaded "크기 (mm) · 부피 · 받침 필요 면").
 * 휴대폰에서 세 칸이면 셋째 칸을 아래 줄 전체로 내린다. 말로 만들기 결과와 올린 파일 고치기가 같이 쓴다
 */
export function MeasurementList({
  rows,
}: Readonly<{ rows: readonly Measurement[] }>) {
  return (
    <dl
      className={cn(
        'grid border-t border-stage-border',
        MEASUREMENT_COLUMNS[Math.min(rows.length, 3)],
      )}
    >
      {rows.map((row) => (
        <div
          key={row.term}
          className="grid gap-0.5 border-stage-border px-4 py-2.5 not-first:border-l max-sm:nth-3:col-span-2 max-sm:nth-3:border-t max-sm:nth-3:border-l-0"
        >
          <dt className="text-caption text-muted-foreground">{row.term}</dt>
          <dd className="text-label font-semibold tabular-nums">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}
