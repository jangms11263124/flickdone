'use client';

import { ModelPreviewDialog } from '@/features/model-viewer/components/model-preview-dialog';
import type { ReviewTaskDetail } from '../types';

type ReviewFile = ReviewTaskDetail['items'][number]['file'];

export function ReviewModelPreview({
  file,
  itemNo,
}: Readonly<{ file: ReviewFile; itemNo: number }>) {
  return (
    <ModelPreviewDialog
      fileId={file.fileId}
      name={file.name ?? `품목 ${itemNo} 모델`}
      title={`품목 ${itemNo} 3D 모델`}
    />
  );
}
