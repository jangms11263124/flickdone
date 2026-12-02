'use client';

import type { ReactNode } from 'react';
import { RetryAlert } from '@/features/quotes/components/retry-alert';
import { useModelJobPreview } from '../hooks/use-model-job-preview';
import {
  uploadedVersionName,
  type ModelVersion,
} from '../utils/model-versions';
import { resultMeasurements } from '../utils/result-checks';
import { GRID_MM } from './gen-result-stage';
import { MeasurementList, type Measurement } from './measurement-list';
import {
  ModelViewerSlot,
  type ModelViewerProps,
  type ViewerModel,
} from './model-viewer-slot';
import { VersionPicker } from './version-picker';

/** 고객이 올린 원본 파일. 뷰어 주소 · 치수는 02 화면이 이미 가진 값을 넘긴다 (S15P31D110-236) */
export type OriginalModel = {
  fileId: string;
  format: 'stl' | 'obj';
  /** 뷰어용 서명 URL (GET /files/{fileId}/download-url). 아직 없으면 null */
  url: string | null;
  /** 02 분석값. 수정 결과와 같은 칸(크기 (mm) · 부피 · 받침 필요 면, 세 칸까지)으로 넘겨 바꿔 볼 때 칸이 같게 한다 */
  measurements: readonly Measurement[];
  /** 뷰어가 주소를 열지 못했을 때(만료) 다시 받는다 */
  onLoadError?: () => void;
};

/**
 * 올린 파일을 말로 고친 뒤의 모델 칸 (와이어프레임 EditUploaded 왼쪽). 3D 뷰어 자리, 그 아래 이력 고르기(원본 · 수정 N)와 치수.
 * - 고른 모양 하나만 모델 칸 크기 그대로 크게 보인다. 원본과 수정을 나란히 놓고 비교하지 않는다 (2026-11-03 민석)
 * - 이력 고르기는 원본과 가장 최근 수정 둘만, 이름만 ('구멍 5mm' 같은 덧붙임 없음, 2026-11-04 민석)
 * - 수정은 출력될 모습 preview.glb(회색), 원본은 올린 파일 그대로. 수정 미리보기 주소는 뷰어가 있을 때만 받는다
 */
export function EditUploadedStage({
  original,
  versions,
  selected,
  onSelect,
  renderViewer,
  disabled = false,
}: Readonly<{
  original: OriginalModel;
  /** 다 만든 수정들 (useEditUploaded.versions) */
  versions: readonly ModelVersion[];
  /** 0은 원본, n은 수정 n (useEditUploaded.selected) */
  selected: number;
  onSelect: (selected: number) => void;
  /** 3D 뷰어(S15P31D110-48 · 56 · 57). 없으면 자리 표시 */
  renderViewer?: (props: ModelViewerProps) => ReactNode;
  /** 다른 수정을 만드는 중이면 고르기를 잠근다 */
  disabled?: boolean;
}>) {
  const version = selected > 0 ? versions[selected - 1] : undefined;
  const preview = useModelJobPreview(
    renderViewer ? (version?.job.jobId ?? null) : null,
  );
  const count = versions.length;
  const picks = count > 0 ? [0, count] : [];

  const model: ViewerModel = version
    ? {
        key: version.job.jobId,
        url: preview.urls?.previewGlbUrl ?? null,
        format: 'glb',
        label: uploadedVersionName(selected),
      }
    : {
        key: original.fileId,
        url: original.url,
        format: original.format,
        label: uploadedVersionName(0),
      };

  return (
    <div className="grid">
      <div className="grid gap-3 bg-canvas">
        <div className="relative">
          <ModelViewerSlot
            model={model}
            gridMm={GRID_MM}
            onLoadError={version ? preview.reload : original.onLoadError}
            renderViewer={renderViewer}
          />
          {/* 3D 미리보기 눈금 글씨와 같이 11px · 자리표시 색 (S15P31D110-380) */}
          <p className="pointer-events-none absolute bottom-2 left-4 text-[0.6875rem] leading-4 text-placeholder">
            바닥 격자 한 칸 = {GRID_MM}mm
          </p>
        </div>
        {/* 다시 할 수 있는 오류: 빨간 상자 없이 빨간 문구와 옆 옅은 파란 작은 버튼 (docs/ui-rules.md 2.3) */}
        {version && preview.error && (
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
              labels={picks.map(uploadedVersionName)}
              selected={Math.max(picks.indexOf(selected), 0)}
              onSelect={(position) => onSelect(picks[position] ?? selected)}
              disabled={disabled}
            />
          </div>
        ) : (
          <div className="pb-1" />
        )}
      </div>
      <MeasurementList
        rows={
          version
            ? resultMeasurements(version.job.result)
            : original.measurements
        }
      />
    </div>
  );
}
