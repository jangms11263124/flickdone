'use client';

import { Button } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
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
    <div data-slot="model-viewer">
      {preview.problem ? (
        <div
          role={waiting ? 'status' : 'alert'}
          className="grid min-h-80 place-content-center gap-3 px-6 py-10 text-center text-label text-muted-foreground"
        >
          <Sentences text={PROBLEMS[preview.problem]} />
          {(preview.problem === 'unavailable' ||
            preview.problem === 'preview-not-ready') && (
            <Button
              variant="secondary"
              className="justify-self-center"
              onClick={preview.retry}
            >
              다시 불러오기
            </Button>
          )}
        </div>
      ) : (
        <ModelViewer
          model={preview.model}
          dimensionsMm={analysis?.bboxMm}
          showDimensions={false}
          onLoadError={preview.onLoadError}
          onRetry={preview.retry}
        />
      )}
      {preview.file && (
        <p className="px-4 py-2 text-caption text-muted-foreground">
          원본 파일 단위: {preview.file.unit === 'INCH' ? 'inch' : 'mm'}
        </p>
      )}
      {analysis?.notice && (
        <p role="status" className="px-4 py-3 text-label text-muted-foreground">
          <Sentences text={analysis.notice.message} />
        </p>
      )}
    </div>
  );
}

/** 분석 조회는 주변 견적 화면에서 재사용하고 선택한 파일의 주소만 요청합니다. */
export function FileModelViewer({
  file,
  analysis,
  inaccessible,
  analysisUnavailable,
  onRetryAnalysis,
  enabled,
  scopeKey,
}: Readonly<Props>) {
  if (!file) return <ModelViewer model={null} />;
  if (!enabled)
    return (
      <div
        role="status"
        className="grid min-h-80 place-content-center px-6 text-label text-muted-foreground"
      >
        로그인 상태를 확인하고 있어요.
      </div>
    );
  if (inaccessible)
    return (
      <div
        role="alert"
        className="grid min-h-80 place-content-center px-6 text-center text-label text-muted-foreground"
      >
        이 파일을 볼 수 없어요. 접근 권한을 확인해주세요.
      </div>
    );
  return (
    <>
      <FilePreviewSession
        key={JSON.stringify([scopeKey, file.fileId])}
        file={file}
        analysis={analysis}
      />
      {analysisUnavailable && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-label"
        >
          <p className="text-danger">분석 정보를 불러오지 못했어요.</p>
          {onRetryAnalysis && (
            <Button variant="soft" size="sm" onClick={onRetryAnalysis}>
              다시 불러오기
            </Button>
          )}
        </div>
      )}
    </>
  );
}
