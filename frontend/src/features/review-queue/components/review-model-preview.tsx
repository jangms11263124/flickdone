'use client';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { useSessionStore } from '@/features/auth/stores/session-store';
import { useFileAnalyses } from '@/features/files/hooks/use-file-analyses';
import { FileModelViewer } from '@/features/model-viewer/components/file-model-viewer';
import { ViewerGesturesProvider } from '@/features/model-viewer/components/viewer-gestures';
import type { ReviewTaskDetail } from '../types';

type ReviewFile = ReviewTaskDetail['items'][number]['file'];

export function ReviewModelPreview({
  file,
  itemNo,
}: Readonly<{ file: ReviewFile; itemNo: number }>) {
  const name = file.name ?? `품목 ${itemNo} 모델`;
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="secondary" size="sm" className="justify-self-start">
          3D 모델 보기
        </Button>
      </DialogTrigger>
      <DialogContent size="wide">
        <DialogHeader>
          <DialogTitle>품목 {itemNo} 3D 모델</DialogTitle>
          <DialogDescription className="font-mono wrap-anywhere">
            {name}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="pb-6 md:pb-8">
          <div className="overflow-hidden rounded-field border border-border lg:flex lg:h-[min(58dvh,30rem)] lg:flex-col">
            {/* 운영자 검토는 창 안이라 페이지 스크롤과 겹치지 않는다. 휠 확대 · 한 손가락 회전을 그대로 둔다 */}
            <ViewerGesturesProvider value="viewer">
              <SelectedReviewModel fileId={file.fileId} name={name} />
            </ViewerGesturesProvider>
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

function SelectedReviewModel({
  fileId,
  name,
}: Readonly<{ fileId: string; name: string }>) {
  const staffId = useSessionStore((state) => state.user?.publicId);
  const scopeKey = staffId ?? '';
  const enabled = Boolean(staffId);
  const { analyses, inaccessible, unavailable, retry } = useFileAnalyses(
    [fileId],
    scopeKey,
    enabled,
  );

  return (
    <FileModelViewer
      file={{ fileId, name }}
      analysis={analyses[fileId]}
      inaccessible={inaccessible.has(fileId)}
      analysisUnavailable={unavailable.has(fileId)}
      onRetryAnalysis={retry}
      enabled={enabled}
      scopeKey={scopeKey}
    />
  );
}
