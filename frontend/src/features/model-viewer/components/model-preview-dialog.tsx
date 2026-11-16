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
import { FileModelViewer } from './file-model-viewer';
import { ViewerGesturesProvider } from './viewer-gestures';

/**
 * 운영자가 품목의 3D 모델을 창에서 돌려 보는 버튼 (검수 큐 · 운영자 주문 상세).
 * 창을 열 때만 그 파일의 분석 · 미리보기 주소를 받는다. 접근 권한은 서버가 정한다(운영자 · 관리자는 모든 파일).
 * `ariaLabel`은 한 화면에 이 버튼이 여러 개일 때 어느 품목의 것인지 알리는 이름이다
 */
export function ModelPreviewDialog({
  fileId,
  name,
  title,
  ariaLabel,
}: Readonly<{
  fileId: string;
  /** 파일 이름. 창 설명과 뷰어 이름으로 쓴다 */
  name: string;
  /** 창 제목 (예: '품목 1 3D 모델') */
  title: string;
  ariaLabel?: string;
}>) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          variant="secondary"
          size="sm"
          className="justify-self-start"
          aria-label={ariaLabel}
        >
          3D 모델 보기
        </Button>
      </DialogTrigger>
      <DialogContent size="wide">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="font-filename wrap-anywhere">
            {name}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="pb-6 md:pb-8">
          <div className="overflow-hidden rounded-field border border-border lg:flex lg:h-[min(58dvh,30rem)] lg:flex-col">
            {/* 창 안이라 페이지 스크롤과 겹치지 않는다. 휠 확대 · 한 손가락 회전을 그대로 둔다 */}
            <ViewerGesturesProvider value="viewer">
              <SelectedModel fileId={fileId} name={name} />
            </ViewerGesturesProvider>
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

function SelectedModel({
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
