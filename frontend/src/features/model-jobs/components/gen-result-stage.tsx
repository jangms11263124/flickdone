'use client';

import { useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import type { LengthUnit } from '@/features/files/utils/model-file';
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
import { HoldButton } from './hold-button';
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
 * - 수정을 보는 동안 뷰어 왼쪽 위 '누르고 있으면 처음 모양' 단추: 누르는 동안 처음 모양, 떼면 고른 모양.
 *   카메라 각도는 그대로다. 휴대폰도 모델 길게 누르기(돌리기와 겹침) 대신 이 단추를 쓴다
 *   (S15P31D110-234 B안 · 236. 2026-11-13 QA 77번에서 토글로 바꿨다가 3차 QA 4번에서 되돌림)
 */
export function GenResultStage({
  versions,
  selected,
  onSelect,
  renderViewer,
  unit = 'MM',
}: Readonly<{
  versions: readonly ModelVersion[];
  selected: number;
  onSelect: (index: number) => void;
  /** 3D 뷰어(S15P31D110-48 · 56 · 57). 없으면 자리 표시 */
  renderViewer?: (props: ModelViewerProps) => ReactNode;
  /** 아래 치수를 보이는 단위 (모델 칸 아래 mm · inch, 3차 QA 5번) */
  unit?: LengthUnit;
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
  const measurements = resultMeasurements(version.job.result, unit);
  const picks = pickableVersions(versions.length);

  return (
    // 넓은 화면은 칸 높이 안에서 뷰어가 남는 높이를 채우고 아래 치수 줄은 늘 보인다(올린 파일의 FileModelViewer와 같다, 4차 QA 1번)
    <div className="grid lg:flex lg:min-h-0 lg:flex-1 lg:flex-col">
      <div className="grid gap-3 bg-canvas lg:flex lg:min-h-0 lg:flex-1 lg:flex-col">
        {/* 모양 고르기는 뷰어 아래 줄에 따로 두지 않고 뷰어 아래 가운데에 얹어 미리보기를 키운다.
            왼쪽 아래 조작 안내(bottom-3)와 겹치지 않게 그 위에 둔다. 넓은 화면은 뷰어가 칸 높이를 채우고,
            좁은 화면은 뷰어 높이가 정해져 있어 고르기 줄이 쓰던 만큼(4rem) 뷰어를 늘려 모델이 가려지지 않게 한다(!415 리뷰) */}
        <div
          className={cn(
            'relative grid lg:flex lg:min-h-0 lg:flex-1 lg:flex-col',
            picks.length > 0 &&
              'max-md:[&_[data-slot=viewer-stage]]:h-80 md:max-lg:[&_[data-slot=viewer-stage]]:h-[28rem]',
          )}
        >
          <ModelViewerSlot
            className="lg:min-h-48 lg:flex-1"
            model={model}
            gridMm={GRID_MM}
            sizeMm={version.job.result.mesh.bboxMm}
            onLoadError={(key) =>
              key === holdModel?.key ? firstPreview.reload() : preview.reload()
            }
            holdModel={holdModel}
            holding={holding}
            corner={
              holdModel && (
                // 누르고 있는 동안만 처음 모양, 떼면 고른 모양 (3차 QA 4번: 77번의 토글을 되돌림)
                <HoldButton
                  holding={holding}
                  onHoldChange={(on) =>
                    setHold(on ? { jobId: version.job.jobId } : null)
                  }
                >
                  누르고 있으면 처음 모양
                </HoldButton>
              )
            }
            renderViewer={renderViewer}
          />
          {picks.length > 0 && (
            <div className="pointer-events-none absolute inset-x-0 bottom-10 flex justify-center px-4">
              <div className="pointer-events-auto">
                <VersionPicker
                  labels={picks.map(versionName)}
                  selected={Math.max(picks.indexOf(index), 0)}
                  onSelect={(position) => onSelect(picks[position] ?? index)}
                />
              </div>
            </div>
          )}
        </div>
        {/* 다시 할 수 있는 오류: 빨간 상자 없이 빨간 문구와 옆 옅은 파란 작은 버튼 (docs/ui-rules.md 2.3) */}
        {/* 처음 모양을 못 받으면 단추를 눌러도 고른 모양이 그대로 보인다(따로 알리지 않는다) */}
        {preview.error && (
          <div className="px-4 pb-3">
            <RetryAlert
              message={preview.error}
              actionLabel="다시 불러오기"
              onRetry={preview.reload}
            />
          </div>
        )}
      </div>
      <MeasurementList rows={measurements} />
    </div>
  );
}
