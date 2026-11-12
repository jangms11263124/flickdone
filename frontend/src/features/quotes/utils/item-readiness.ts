import type { BadgeTone } from '@/components/ui/badge';
import type { FileAnalysis } from '@/features/files/api/files-api';
import type { DraftQuoteItem } from '../api/quotes-api';

/**
 * 파일(품목)마다 견적을 받을 준비가 됐는지 (docs/screens.md 5장 6번 "재질 필요 · 분석 중 · 교체 필요").
 * 준비된 파일은 탭에 표시하지 않고, 고객이 할 일이나 기다릴 일이 있는 파일만 배지로 알린다
 * review: 분석이 실패했거나 수리하지 못한 파일. 견적은 받을 수 있고 운영자가 확인한다 (docs/api.md finalize 판정)
 * checkFailed: 분석 상태를 거듭 조회하지 못한 파일. 견적 받기에서 서버가 판정한다 (분석 중이면 QUOTE_NOT_READY)
 */
export type ItemReadiness =
  | 'ready'
  | 'review'
  | 'checkFailed'
  | 'needsMaterial'
  | 'needsQuantity'
  | 'analyzing'
  | 'replace';

// 고객 화면 상태 규칙(docs/screens.md 5장 27번): 고객이 할 일은 노랑, 문제는 빨강, 기다리는 상태는 글자만
export const READINESS_LABEL: Record<
  ItemReadiness,
  { text: string; tone: BadgeTone } | null
> = {
  ready: null,
  review: { text: '운영자 확인', tone: 'plain' },
  checkFailed: { text: '확인 실패', tone: 'warning' },
  needsMaterial: { text: '재질 필요', tone: 'warning' },
  needsQuantity: { text: '수량 필요', tone: 'warning' },
  analyzing: { text: '분석 중', tone: 'plain' },
  replace: { text: '교체 필요', tone: 'danger' },
};

/** 분석 결과를 아직 기다리는 중 (아직 조회 전 · 대기 · 실행 중) */
export function isAnalyzing(analysis: FileAnalysis | undefined) {
  return (
    !analysis ||
    analysis.status === null ||
    analysis.status === 'QUEUED' ||
    analysis.status === 'RUNNING'
  );
}

/**
 * 아직 분석을 기다리는 파일이 있는지. 준비 상태(재질 필요가 먼저 나옴)가 아니라 분석 상태를 직접 본다.
 * 조회가 거듭 실패한 파일(unavailable)은 영영 기다리지 않게 뺀다
 */
export function hasAnalyzingFile(
  fileIds: readonly string[],
  analyses: Readonly<Record<string, FileAnalysis | undefined>>,
  unavailable: ReadonlySet<string>,
) {
  return fileIds.some(
    (id) => !unavailable.has(id) && isAnalyzing(analyses[id]),
  );
}

/** 고객이 할 일(교체 · 재질 · 수량)을 기다림(분석 중)보다 먼저 보여 준다 */
export function itemReadiness(
  item: DraftQuoteItem,
  analysis: FileAnalysis | undefined,
  /** 분석 상태 조회가 거듭 실패해 더 묻지 않는 파일 (use-file-analyses) */
  unavailable = false,
): ItemReadiness {
  // 파일을 읽지 못함 → 견적 받기가 422 FILE_INVALID로 막힌다
  if (analysis?.failureReason === 'PARSE_ERROR') return 'replace';
  if (!item.options.materialCode) return 'needsMaterial';
  if (!item.options.quantity) return 'needsQuantity';
  if (!analysis && unavailable) return 'checkFailed';
  if (isAnalyzing(analysis)) return 'analyzing';
  if (analysis?.status === 'FAILED' || analysis?.computable === false) {
    return 'review';
  }
  return 'ready';
}

/** 견적 받기를 누를 수 있는 상태 (운영자 확인으로 가는 파일 포함) */
export function canFinalize(readiness: ItemReadiness) {
  return (
    readiness === 'ready' ||
    readiness === 'review' ||
    readiness === 'checkFailed'
  );
}

/** 아래 안내줄: "준비된 파일 1 / 3 · 재질을 골라주세요 · gear_old.stl을 바꿔주세요" */
export function readinessSummary(
  entries: { name: string; readiness: ItemReadiness }[],
) {
  const readyCount = entries.filter((e) => canFinalize(e.readiness)).length;
  const has = (r: ItemReadiness) => entries.some((e) => e.readiness === r);
  const toReplace = entries
    .filter((e) => e.readiness === 'replace')
    .map((e) => e.name);
  const todo = [
    has('needsMaterial') && '재질을 골라주세요',
    has('needsQuantity') && '수량을 정해주세요',
    toReplace.length > 0 && `${toReplace.join(', ')}을 바꿔주세요`,
    has('analyzing') && '분석이 끝날 때까지 기다려주세요',
    has('checkFailed') &&
      '분석 상태를 확인하지 못한 파일은 견적을 받을 때 다시 확인해요',
  ].filter((text): text is string => Boolean(text));
  return {
    readyCount,
    allReady: entries.length > 0 && readyCount === entries.length,
    /** 예상 금액을 미리 계산할 수 있음: 준비된 파일이 있고 바꿔야 할 파일이 없다(있으면 미리보기 전체가 422 FILE_INVALID) */
    estimable: readyCount > 0 && toReplace.length === 0,
    /** 개수 말고 알릴 말이 있음. 모두 준비돼도 확인 실패 안내는 보여야 한다 */
    hasNote: todo.length > 0 || entries.length === 0,
    // 파일이 없으면(마지막 파일을 뺌) 개수 대신 할 일만 (docs/screens.md 5장 56번)
    text:
      entries.length === 0
        ? '파일을 올려주세요'
        : [`준비된 파일 ${readyCount} / ${entries.length}`, ...todo].join(
            ' · ',
          ),
  };
}
