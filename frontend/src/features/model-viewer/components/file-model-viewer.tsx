'use client';

import type { MouseEvent, ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import { refocusWithin } from '@/lib/focus';
import { cn } from '@/lib/utils';
import type { FileAnalysis } from '@/features/files/api/files-api';
import type { ReanalyzeError } from '@/features/files/hooks/use-reanalyze';
import { analysisNoticeText } from '@/features/files/utils/reanalyze-error-message';
import {
  previewRevision,
  useFilePreview,
  type PreviewProblem,
} from '../hooks/use-file-preview';
import type { ViewerMarker } from '../types';
import { ModelViewer } from './model-viewer';
import { useViewerGestures } from './viewer-gestures';

/** 분석하지 못한 파일 다시 분석 (S15P31D110-285). 버튼은 분석 상태의 canRetry가 참일 때만 둔다 */
export type ReanalyzeControl = {
  /** 보내는 중. 그동안 다시 누를 수 없다 */
  pending: boolean;
  error: ReanalyzeError | null;
  /** 화면이 잠긴 동안(AI가 읽는 중 · 견적 받는 중) */
  disabled?: boolean;
  /** 보냈으면 true(버튼이 사라진다). 다시 누를 수 있게 남으면 false */
  onReanalyze: () => Promise<boolean>;
};

type Props = {
  file: { fileId: string; name: string } | null;
  analysis?: FileAnalysis;
  inaccessible?: boolean;
  analysisUnavailable?: boolean;
  onRetryAnalysis?: () => void;
  reanalyze?: ReanalyzeControl;
  enabled: boolean;
  scopeKey: string;
  /**
   * 휴대폰에서 미리보기를 낮게(208px) 두고 원본 파일 단위를 뷰어 왼쪽 위에 겹쳐 쓴다.
   * 제작 조건 화면은 첫 화면에 조건이 보여야 해서 켠다. 운영자 검토 화면은 그대로 둔다 (S15P31D110-345)
   */
  compactPhone?: boolean;
  /**
   * 읽지 못한 파일(PARSE_ERROR)을 다른 파일로 바꾼다. 있으면 안내 아래에 '다른 파일로 바꾸기'를 둔다.
   * 칩의 ✕ → 확인 → '추가' → 파일 고르기를 고객이 스스로 찾지 않게 한다 (S15P31D110-345)
   */
  replace?: { onReplace: () => void; disabled?: boolean };
  /**
   * 모델 위에 찍을 점. 좌표는 분석 메시 mm 기준이고, 미리보기 파일 단위(inch면 25.4로 나눔)로 바꿔 넘긴다.
   * 운영자 검토의 벽 두께 제외 관측 위치 (S15P31D110-427)
   */
  markersMm?: readonly MarkerMm[];
};
export type MarkerMm = {
  key: string;
  pointMm: readonly number[];
  /** 있으면 pointMm과 선으로 잇는 끝점 */
  toMm?: readonly number[];
};
const PROBLEMS: Record<PreviewProblem, string> = {
  waiting: '파일이 준비되면 미리보기를 보여드릴게요.',
  deleted: '삭제된 파일이에요. 다른 파일을 올려주세요.',
  inaccessible: '이 파일을 볼 수 없어요. 접근 권한을 확인해주세요.',
  invalid: '파일을 읽지 못했어요. 다른 파일을 올려주세요.',
  unsupported: 'STL · OBJ 파일만 미리 볼 수 있어요.',
  noPreview: '이 파일은 3D 미리보기 없이 진행해요.',
  unavailable: '미리보기를 불러오지 못했어요.',
};
/**
 * 미리보기가 없는 파일인데 분석이 실패했을 때(아래 안내가 '다시 분석', 하루 3번을 다 썼으면 내일 다시).
 * 다시 분석이 성공하면 화면용 미리보기도 함께 생겨 "진행해요"가 맞지 않는다 (docs/api.md 12.1 displayPreview)
 */
const NO_PREVIEW_REANALYZE = '다시 분석하면 미리보기를 볼 수 있어요.';
/** 읽지 못한 파일의 까닭 (분석 실패 PARSE_ERROR: 파일이 깨졌거나 형식이 맞지 않음) */
const PARSE_ERROR_REASON = '파일이 손상됐거나 STL · OBJ 형식이 아니에요.';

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
  // 3D 뷰어와 같은 높이를 지켜 미리보기가 뜰 때 아래 내용이 밀리지 않게 한다 (compactPhone은 바깥 칸이 208px로 맞춘다)
  const gestures = useViewerGestures();
  return (
    <div
      data-slot="viewer-stage"
      role={error ? 'alert' : 'status'}
      className={cn(
        'grid place-content-center gap-3 px-6 py-10 text-center text-label text-muted-foreground lg:min-h-0 lg:flex-1',
        gestures === 'page' ? 'min-h-64' : 'min-h-80',
      )}
    >
      {children}
    </div>
  );
}

/**
 * 다시 분석을 보내면 안내와 버튼이 분석 중으로 바뀌어 사라진다. 그 뒤 미리보기 자리에 생기는 누를 곳으로 포커스를 옮긴다.
 * 보내는 동안은 버튼이 꺼져 포커스가 이미 빠져 있다. 그사이 고객이 옮긴 포커스는 빼앗지 않는다 (docs/ui-rules.md 10.2)
 */
function reanalyzeHere(
  event: MouseEvent<HTMLButtonElement>,
  reanalyze: () => Promise<boolean>,
) {
  const anchor = event.currentTarget.closest('[data-slot="model-viewer"]');
  void reanalyze().then((gone) => {
    if (gone && anchor) refocusWithin(anchor);
  });
}

/**
 * 원본 파일 단위와 분석 안내. 다시 분석할 수 있는 실패(canRetry)면 안내 옆에 '다시 분석'을 둔다(docs/ui-rules.md 2.3 문구 옆 버튼).
 * 보내지 못하면 안내 자리에 빨간 문구로 알리고, 다시 눌러도 같은 실패(하루 3번 · 대상 아님 · 삭제)면 버튼을 거둔다
 */
function PreviewInfo({
  unit,
  analysis,
  reanalyze,
  unitInCorner = false,
}: Readonly<{
  unit?: 'mm' | 'inch';
  analysis?: FileAnalysis;
  reanalyze?: ReanalyzeControl;
  /** 휴대폰에서는 단위를 뷰어 왼쪽 위(ModelViewer corner)에 쓰고 여기서는 뺀다 */
  unitInCorner?: boolean;
}>) {
  const notice = analysisNoticeText(analysis);
  const error = reanalyze?.error ?? null;
  // 분석을 다시 시작했거나 결과가 생겨 안내가 없어지면 지난 실패 문구도 보이지 않는다
  const shownError = notice ? error : null;
  if (!unit && !notice) return null;
  // 휴대폰에서 단위만 있고 안내가 없으면 빈 칸이 남지 않게 통째로 숨긴다
  const unitOnly = unitInCorner && !notice;
  const canRetry =
    analysis?.canRetry === true && reanalyze !== undefined && !error?.final;
  return (
    <div
      className={cn(
        'lg:pointer-events-none lg:absolute lg:top-3 lg:right-32 lg:left-3 lg:w-fit lg:rounded-field lg:bg-canvas/90',
        unitOnly && 'max-md:hidden',
      )}
    >
      {unit && (
        <p
          className={cn(
            'px-4 py-2 text-caption text-muted-foreground lg:px-2 lg:py-1',
            unitInCorner && 'max-md:hidden',
          )}
        >
          원본 파일 단위: {unit}
        </p>
      )}
      {notice && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 lg:px-2 lg:py-1">
          {shownError ? (
            <p
              role="alert"
              className="min-w-0 grow basis-40 text-label text-danger"
            >
              <Sentences text={shownError.message} />
            </p>
          ) : (
            <output className="min-w-0 grow basis-40 text-label text-muted-foreground">
              <Sentences text={notice} />
            </output>
          )}
          {canRetry && (
            <Button
              variant="soft"
              size="sm"
              className="ml-auto lg:pointer-events-auto"
              loading={reanalyze.pending}
              loadingText="보내는 중"
              disabled={reanalyze.disabled}
              onClick={(event) => reanalyzeHere(event, reanalyze.onReanalyze)}
            >
              다시 분석
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function FilePreviewSession({
  file,
  analysis,
  reanalyze,
  compactPhone = false,
  markersMm,
}: Readonly<{
  file: NonNullable<Props['file']>;
  analysis?: FileAnalysis;
  reanalyze?: ReanalyzeControl;
  compactPhone?: boolean;
  markersMm?: Props['markersMm'];
}>) {
  const preview = useFilePreview(
    file.fileId,
    file.name,
    previewRevision(analysis),
  );
  // 기다리는 중과 미리보기가 없는 파일(실패가 아니라 정해진 마지막 상태)은 조용히 알린다 (docs/ui-rules.md 10.4)
  const quiet =
    preview.problem === 'waiting' || preview.problem === 'noPreview';
  const problemText =
    preview.problem === 'noPreview' &&
    analysis?.notice?.code === 'ANALYSIS_FAILED'
      ? NO_PREVIEW_REANALYZE
      : preview.problem && PROBLEMS[preview.problem];
  let unit: 'mm' | 'inch' | undefined;
  if (preview.file) unit = preview.file.unit === 'INCH' ? 'inch' : 'mm';
  const markers = markersInFileUnit(
    markersMm,
    markerUnitMm(preview.source, unit),
  );
  return (
    <>
      {problemText ? (
        <PreviewMessage error={!quiet}>
          <Sentences text={problemText} />
          {/* 다시 받으면 달라질 수 있는 일반 실패에만 둔다. 미리보기가 없는 파일(noPreview)은 다시 눌러도 같다 */}
          {preview.problem === 'unavailable' && (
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
          markers={markers}
          corner={
            compactPhone &&
            unit && (
              <p className="pointer-events-none text-caption text-muted-foreground md:hidden">
                원본 파일 단위: {unit}
              </p>
            )
          }
        />
      )}
      <PreviewInfo
        unit={unit}
        unitInCorner={compactPhone && !preview.problem}
        // 삭제된 파일은 미리보기 자리가 '삭제된 파일이에요'로 알린다. 분석 안내(다시 분석 · 하루 3번)는 맞지 않아 거둔다
        analysis={preview.problem === 'deleted' ? undefined : analysis}
        reanalyze={reanalyze}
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
  reanalyze,
  enabled,
  scopeKey,
  compactPhone,
  replace,
  markersMm,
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
  if (analysis?.failureReason === 'PARSE_ERROR') {
    if (!replace)
      return (
        <PreviewMessage error>
          <Sentences text={analysis.notice?.message ?? PROBLEMS.invalid} />
        </PreviewMessage>
      );
    // 무엇이 문제인지 · 왜인지 · 할 일을 한자리에. 서버가 안내를 주면 그 말을 까닭으로 쓴다
    return (
      <PreviewMessage error>
        <p className="text-body font-semibold text-foreground">
          파일을 읽지 못했어요
        </p>
        <p>
          <Sentences text={analysis.notice?.message ?? PARSE_ERROR_REASON} />
        </p>
        <Button
          variant="primary"
          className="justify-self-center"
          onClick={replace.onReplace}
          disabled={replace.disabled}
        >
          다른 파일로 바꾸기
        </Button>
      </PreviewMessage>
    );
  }
  return (
    <FilePreviewSession
      key={JSON.stringify([scopeKey, file.fileId])}
      file={file}
      analysis={analysis}
      reanalyze={reanalyze}
      compactPhone={compactPhone}
      markersMm={markersMm}
    />
  );
}

/**
 * 받은 미리보기 파일 1단위가 몇 mm인지. PREVIEW 메시는 분석 메시(mm)를 그대로 쓰고, 원본은 파일 단위다.
 * 모르면(주소 · 파일 정보를 받기 전) null이라 점을 찍지 않는다. 엉뚱한 자리에 찍히는 것보다 낫다
 */
function markerUnitMm(
  source: 'PREVIEW' | 'ORIGINAL' | null,
  unit: 'mm' | 'inch' | undefined,
): number | null {
  if (source === 'PREVIEW') return 1;
  if (source === 'ORIGINAL' && unit) return unit === 'inch' ? 25.4 : 1;
  return null;
}

/** mm 좌표를 미리보기 파일 단위로. 세 값이 모두 유한한 점만 남긴다 */
function markersInFileUnit(
  markersMm: Props['markersMm'],
  unitMm: number | null,
): ViewerMarker[] | undefined {
  if (unitMm === null) return undefined;
  const toFile = (mm: readonly number[] | undefined) => {
    if (mm?.length !== 3 || !mm.every(Number.isFinite)) return null;
    const [x, y, z] = mm;
    return [x / unitMm, y / unitMm, z / unitMm] satisfies ViewerMarker['point'];
  };
  const markers = (markersMm ?? []).flatMap(({ key, pointMm, toMm }) => {
    const point = toFile(pointMm);
    if (!point) return [];
    const to = toFile(toMm);
    return [{ key, point, ...(to && { to }) }] satisfies ViewerMarker[];
  });
  return markers.length > 0 ? markers : undefined;
}

/** 분석 조회는 주변 견적 화면에서 재사용하고 선택한 파일의 주소만 요청합니다. */
export function FileModelViewer(props: Readonly<Props>) {
  return (
    <div
      data-slot="model-viewer"
      className={cn(
        'lg:relative lg:flex lg:min-h-48 lg:flex-1 lg:flex-col',
        props.compactPhone &&
          'max-md:[&_[data-slot=viewer-stage]]:h-52 max-md:[&_[data-slot=viewer-stage]]:min-h-52',
      )}
    >
      <PreviewContent {...props} />
    </div>
  );
}
