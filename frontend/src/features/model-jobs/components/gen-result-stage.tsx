'use client';

import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { RetryAlert } from '@/features/quotes/components/retry-alert';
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
import { MeasurementList } from './measurement-list';
import { VersionPicker } from './version-picker';

/** 바닥 격자 한 칸 (와이어프레임 GenResult "바닥 격자 한 칸 = 10mm") */
export const GRID_MM = 10;

/**
 * 다 만든 모양을 보는 모델 칸 (와이어프레임 GenResult 왼쪽). 3D 뷰어 자리, 그 아래 이력 고르기(처음 모양 · 수정 N)와
 * 치수를 둔다.
 * - 한 칸에 두 모양을 나란히 놓고 비교하지 않는다. 고른 모양 하나를 모델 칸 크기 그대로 크게 보이고,
 *   이력 고르기(처음 모양 · 가장 최근 수정 둘만, 이름만)로 바꿔 본다 (2026-11-03 · 11-04 민석)
 * - 출력될 모습 preview.glb(회색, 두께 보강 · 고리 반영)만 보인다. AI가 그린 색(baked.glb)은 출력물 색이 아니고
 *   색은 제작 조건에서 재질로 고르므로 색 모드를 두지 않는다 (2026-11-04 민석)
 * - 미리보기 주소는 뷰어가 있을 때만 받는다(자리 표시만 그릴 때는 쓰지 않는 주소를 받지 않는다)
 * - 수정을 보는 동안 뷰어 왼쪽 위 '눌러서 비교' 단추: 누르면 처음 모양, 한 번 더 누르면 고른 모양.
 *   카메라 각도는 그대로다 (S15P31D110-234 B안 · 236, 2026-11-13 QA 77번)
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
  const index = version ? versions.indexOf(version) : -1;
  const preview = useModelJobPreview(
    renderViewer ? (version?.job.jobId ?? null) : null,
  );
  // 처음 모양을 고르지 않았으면 누르는 동안 보일 처음 모양도 미리 받아 둔다
  const firstVersion = index > 0 ? versions[0] : undefined;
  const firstPreview = useModelJobPreview(
    renderViewer ? (firstVersion?.job.jobId ?? null) : null,
  );
  const [hold, setHold] = useState<{ jobId: string } | null>(null);
  if (!version) return null;
  // 고른 모양이 바뀌면 누르던 것을 놓는다
  const holding = hold !== null && hold.jobId === version.job.jobId;

  const model: ViewerModel = {
    key: version.job.jobId,
    url: preview.urls?.previewGlbUrl ?? null,
    format: 'glb',
    label: versionName(index),
  };
  const holdModel: ViewerModel | null = firstVersion
    ? {
        key: firstVersion.job.jobId,
        url: firstPreview.urls?.previewGlbUrl ?? null,
        format: 'glb',
        label: versionName(0),
      }
    : null;
  const measurements = resultMeasurements(version.job.result);
  const picks = pickableVersions(versions.length);

  return (
    <div className="grid">
      <div className="grid gap-3 bg-canvas">
        <ModelViewerSlot
          model={model}
          gridMm={GRID_MM}
          onLoadError={(key) =>
            key === holdModel?.key ? firstPreview.reload() : preview.reload()
          }
          holdModel={holdModel}
          holding={holding}
          corner={
            holdModel && (
              // 누를 때마다 처음 모양 ↔ 고른 모양 (2026-11-13 QA 77번, 전에는 누르고 있는 동안만)
              <Button
                variant="secondary"
                size="sm"
                aria-pressed={holding}
                onClick={() =>
                  setHold(holding ? null : { jobId: version.job.jobId })
                }
                className="aria-pressed:border-primary aria-pressed:bg-accent"
              >
                눌러서 비교
              </Button>
            )
          }
          renderViewer={renderViewer}
        />
        {/* 다시 할 수 있는 오류: 빨간 상자 없이 빨간 문구와 옆 옅은 파란 작은 버튼 (docs/ui-rules.md 2.3) */}
        {/* 처음 모양을 못 받으면 단추를 눌러도 고른 모양이 그대로 보인다(따로 알리지 않는다) */}
        {preview.error && (
          <div className="px-4">
            <RetryAlert
              message={preview.error}
              actionLabel="다시 불러오기"
              onRetry={preview.reload}
            />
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
      <MeasurementList rows={measurements} />
    </div>
  );
}
