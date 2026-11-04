'use client';

import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useModelJobPreview } from '../hooks/use-model-job-preview';
import {
  pickableVersions,
  versionName,
  type ModelVersion,
} from '../utils/model-versions';
import { resultMeasurements } from '../utils/result-checks';
import {
  ModelViewerSlot,
  type ModelViewerProps,
  type ViewerModel,
} from './model-viewer-slot';
import { VersionPicker } from './version-picker';

/** 바닥 격자 한 칸 (와이어프레임 GenResult "바닥 격자 한 칸 = 10mm") */
export const GRID_MM = 10;

const MEASUREMENT_COLUMNS = [
  '',
  'grid-cols-1',
  'grid-cols-2',
  'grid-cols-2 sm:grid-cols-3',
];

/**
 * 다 만든 모양을 보는 모델 칸 (와이어프레임 GenResult 왼쪽). 3D 뷰어 자리, 그 아래 이력 고르기(처음 모양 · 수정 N)와
 * 치수를 둔다.
 * - 한 칸에 두 모양을 나란히 놓고 비교하지 않는다. 고른 모양 하나를 모델 칸 크기 그대로 크게 보이고,
 *   이력 고르기(처음 모양 · 가장 최근 수정 둘만, 이름만)로 바꿔 본다 (2026-11-03 · 11-04 민석)
 * - 출력될 모습 preview.glb(회색, 두께 보강 · 고리 반영)만 보인다. AI가 그린 색(baked.glb)은 출력물 색이 아니고
 *   색은 제작 조건에서 재질로 고르므로 색 모드를 두지 않는다 (2026-11-04 민석)
 * - 미리보기 주소는 뷰어가 있을 때만 받는다(자리 표시만 그릴 때는 쓰지 않는 주소를 받지 않는다)
 */
export function GenResultStage({
  versions,
  selected,
  onSelect,
  renderViewer,
}: Readonly<{
  versions: readonly ModelVersion[];
  selected: number;
  onSelect: (index: number) => void;
  /** 3D 뷰어(S15P31D110-48 · 56 · 57). 없으면 자리 표시 */
  renderViewer?: (props: ModelViewerProps) => ReactNode;
}>) {
  const version = versions[selected] ?? versions[versions.length - 1];
  const index = versions.indexOf(version);
  const preview = useModelJobPreview(
    renderViewer ? (version?.job.jobId ?? null) : null,
  );
  if (!version) return null;

  const model: ViewerModel = {
    key: version.job.jobId,
    url: preview.urls?.previewGlbUrl ?? null,
    format: 'glb',
    label: versionName(index),
  };
  const measurements = resultMeasurements(version.job.result);
  const picks = pickableVersions(versions.length);

  return (
    <div className="grid">
      <div className="grid gap-3 bg-canvas">
        <div className="relative">
          <ModelViewerSlot
            model={model}
            gridMm={GRID_MM}
            onLoadError={preview.reload}
            renderViewer={renderViewer}
          />
          <p className="pointer-events-none absolute bottom-2 left-4 text-caption text-muted-foreground">
            바닥 격자 한 칸 = {GRID_MM}mm
          </p>
        </div>
        {preview.error && (
          <div
            role="alert"
            className="mx-4 flex flex-wrap items-center justify-between gap-3 rounded-card bg-danger-bg p-3"
          >
            <p className="text-label text-danger">{preview.error}</p>
            <Button onClick={preview.reload}>다시 불러오기</Button>
          </div>
        )}
        {picks.length > 0 ? (
          <div className="flex justify-center px-4 pb-4">
            <VersionPicker
              labels={picks.map(versionName)}
              selected={Math.max(picks.indexOf(index), 0)}
              onSelect={(position) => onSelect(picks[position] ?? index)}
            />
          </div>
        ) : (
          <div className="pb-1" />
        )}
      </div>
      <dl
        className={cn(
          'grid border-t border-border',
          MEASUREMENT_COLUMNS[measurements.length],
        )}
      >
        {measurements.map((row) => (
          <div
            key={row.term}
            className="grid gap-0.5 border-border px-4 py-2.5 not-first:border-l max-sm:nth-3:col-span-2 max-sm:nth-3:border-t max-sm:nth-3:border-l-0"
          >
            <dt className="text-caption text-muted-foreground">{row.term}</dt>
            <dd className="text-label font-semibold tabular-nums">
              {row.value}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
