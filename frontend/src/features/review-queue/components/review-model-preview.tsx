'use client';

import { ModelPreviewDialog } from '@/features/model-viewer/components/model-preview-dialog';
import type { ReviewTaskDetail } from '../types';
import { excludedWallText } from '../utils/review-labels';

type Item = ReviewTaskDetail['items'][number];
type ReviewFile = Item['file'];

export function ReviewModelPreview({
  file,
  itemNo,
  wallExcluded = null,
}: Readonly<{
  file: ReviewFile;
  itemNo: number;
  /** 벽 두께 제외 관측. 있으면 그 위치를 모델 위 점으로 보인다 (S15P31D110-427) */
  wallExcluded?: Item['wallExcludedObservation'];
}>) {
  return (
    <ModelPreviewDialog
      fileId={file.fileId}
      name={file.name ?? `품목 ${itemNo} 모델`}
      title={`품목 ${itemNo} 3D 모델`}
      markersMm={
        wallExcluded
          ? [
              {
                key: 'wall-excluded',
                pointMm: wallExcluded.pointMm,
                toMm: wallExcluded.hitPointMm,
              },
            ]
          : undefined
      }
      markerNote={
        wallExcluded
          ? `빨간 점에서 작은 점까지: 벽 두께 ${excludedWallText(wallExcluded.minimumMm)}. 짧으면 확대해야 선이 보여요. 형상 분석 메시 기준이라 수리한 모델이면 조금 어긋날 수 있어요.`
          : undefined
      }
    />
  );
}
