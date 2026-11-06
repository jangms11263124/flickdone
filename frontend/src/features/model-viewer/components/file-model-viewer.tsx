'use client';

import type { MouseEvent, ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import { refocusWithin } from '@/lib/focus';
import type { FileAnalysis } from '@/features/files/api/files-api';
import {
  previewRevision,
  useFilePreview,
  type PreviewProblem,
} from '../hooks/use-file-preview';
import { ModelViewer } from './model-viewer';

type Props = {
  file: { fileId: string; name: string } | null;
  analysis?: FileAnalysis;
  inaccessible?: boolean;
  analysisUnavailable?: boolean;
  onRetryAnalysis?: () => void;
  enabled: boolean;
  scopeKey: string;
};
const PROBLEMS: Record<PreviewProblem, string> = {
  waiting: '파일이 준비되면 미리보기를 보여드릴게요.',
  'preview-not-ready': '이 파일은 미리보기가 준비된 뒤 볼 수 있어요.',
  deleted: '삭제된 파일이에요. 다른 파일을 올려주세요.',
  inaccessible: '이 파일을 볼 수 없어요. 접근 권한을 확인해주세요.',
  invalid: '파일을 읽지 못했어요. 다른 파일을 올려주세요.',
  unsupported: 'STL · OBJ 파일만 미리 볼 수 있어요.',
  unavailable: '미리보기를 불러오지 못했어요.',
};

/**
 * 다시 불러오면 안내가 미리보기로 바뀌어 누른 버튼이 사라진다. 그 자리에 생기는 3D 화면 · 버튼으로
 * 포커스를 옮긴다 (docs/ui-rules.md 10.2)
 */
function retryHere(event: MouseEvent<HTMLButtonElement>, retry: () => void) {
  const notice = event.currentTarget.closest('[role="alert"], [role="status"]');
  retry();
  const anchor = notice?.parentElement;
  if (notice && anchor) refocusWithin(anchor, notice.previousElementSibling);
}

function PreviewMessage({
  error = false,
  children,
}: Readonly<{ error?: boolean; children: ReactNode }>) {
  return (
    <div
      role={error ? 'alert' : 'status'}
      className="grid min-h-80 place-content-center gap-3 px-6 py-10 text-center text-label text-muted-foreground lg:min-h-0 lg:flex-1"
    >
      {children}
    </div>
  );
}

function PreviewInfo({
  unit,
  notice,
}: Readonly<{ unit?: 'mm' | 'inch'; notice?: string }>) {
  if (!unit && !notice) return null;
  return (
    <div className="lg:pointer-events-none lg:absolute lg:top-3 lg:right-32 lg:left-3 lg:w-fit lg:rounded-field lg:bg-canvas/90">
      {unit && (
        <p className="px-4 py-2 text-caption text-muted-foreground lg:px-2 lg:py-1">
          원본 파일 단위: {unit}
        </p>
      )}
      {notice && (
        <p
          role="status"
          className="px-4 py-3 text-label text-muted-foreground lg:px-2 lg:py-1"
        >
          <Sentences text={notice} />
        </p>
      )}
    </div>
  );
}

function FilePreviewSession({
  file,
  analysis,
}: {
  file: NonNullable<Props['file']>;
  analysis?: FileAnalysis;
}) {
  const preview = useFilePreview(
    file.fileId,
    file.name,
    previewRevision(analysis),
  );
  const waiting =
    preview.problem === 'waiting' || preview.problem === 'preview-not-ready';
  return (
    <>
      {preview.problem ? (
        <PreviewMessage error={!waiting}>
          <Sentences text={PROBLEMS[preview.problem]} />
          {(preview.problem === 'unavailable' ||
            preview.problem === 'preview-not-ready') && (
            <Button
              variant="secondary"
              className="justify-self-center"
              onClick={(event) => retryHere(event, preview.retry)}
            >
              다시 불러오기
            </Button>
          )}
        </PreviewMessage>
      ) : (
        <ModelViewer
          model={preview.model}
          dimensionsMm={analysis?.bboxMm}
          showDimensions={false}
          fillDesktop
          onLoadError={preview.onLoadError}
          onRetry={preview.retry}
        />
      )}
      <PreviewInfo
        unit={
          preview.file
            ? preview.file.unit === 'INCH'
              ? 'inch'
              : 'mm'
            : undefined
        }
        notice={analysis?.notice?.message}
      />
    </>
  );
}

function PreviewContent({
  file,
  analysis,
  inaccessible,
  analysisUnavailable,
  onRetryAnalysis,
  enabled,
  scopeKey,
}: Readonly<Props>) {
  if (!file) return <ModelViewer model={null} fillDesktop />;
  if (!enabled)
    return <PreviewMessage>로그인 상태를 확인하고 있어요.</PreviewMessage>;
  if (inaccessible)
    return (
      <PreviewMessage error>
        이 파일을 볼 수 없어요. 접근 권한을 확인해주세요.
      </PreviewMessage>
    );
  if (analysisUnavailable)
    return (
      <PreviewMessage error>
        <p className="text-danger">분석 정보를 불러오지 못했어요.</p>
        {onRetryAnalysis && (
          <div>
            <Button
              variant="soft"
              size="sm"
              onClick={(event) => retryHere(event, onRetryAnalysis)}
            >
              다시 불러오기
            </Button>
          </div>
        )}
      </PreviewMessage>
    );
  if (analysis?.failureReason === 'PARSE_ERROR')
    return (
      <PreviewMessage error>
        <Sentences text={analysis.notice?.message ?? PROBLEMS.invalid} />
      </PreviewMessage>
    );
  return (
    <FilePreviewSession
      key={JSON.stringify([scopeKey, file.fileId])}
      file={file}
      analysis={analysis}
    />
  );
}

/** 분석 조회는 주변 견적 화면에서 재사용하고 선택한 파일의 주소만 요청합니다. */
export function FileModelViewer(props: Readonly<Props>) {
  return (
    <div
      data-slot="model-viewer"
      className="lg:relative lg:flex lg:min-h-48 lg:flex-1 lg:flex-col"
    >
      <PreviewContent {...props} />
    </div>
  );
}
