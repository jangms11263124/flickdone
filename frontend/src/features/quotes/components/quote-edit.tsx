'use client';

import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useTransition,
  type ChangeEvent,
  type ComponentProps,
  type ReactNode,
  type RefObject,
  type TransitionStartFunction,
} from 'react';
import { useParams } from 'next/navigation';
import { ArrowRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import { useSessionStore } from '@/features/auth/stores/session-store';
import { ModelDropZone } from '@/features/files/components/model-drop-zone';
import { UnitField } from '@/features/files/components/unit-field';
import { UploadChips } from '@/features/files/components/upload-chips';
import { UploadStage } from '@/features/files/components/upload-stage';
import { useFileAnalyses } from '@/features/files/hooks/use-file-analyses';
import { useModelUploads } from '@/features/files/hooks/use-model-uploads';
import { useReanalyze } from '@/features/files/hooks/use-reanalyze';
import { useWindowFileDrop } from '@/features/files/hooks/use-window-file-drop';
import type { FileAnalysis } from '@/features/files/api/files-api';
import { useUploadUnit } from '@/features/files/stores/upload-unit-store';
import type { UploadItem } from '@/features/files/utils/upload-items';
import { describeMeasurements } from '@/features/files/utils/measurements';
import type { LengthUnit } from '@/features/files/utils/model-file';
import { fetchModelJob } from '@/features/model-jobs/api/model-jobs-api';
import { GenResultStage } from '@/features/model-jobs/components/gen-result-stage';
import { renderJobViewer } from '@/features/model-jobs/components/gen-stage';
import {
  readMadeModel,
  type MadeModel,
} from '@/features/model-jobs/utils/gen-limit';
import {
  hasResult,
  type ModelVersion,
} from '@/features/model-jobs/utils/model-versions';
import { FileModelViewer } from '@/features/model-viewer/components/file-model-viewer';
import { ViewerMaterialContext } from '@/features/model-viewer/components/viewer-palette';
import { previewRevision } from '@/features/model-viewer/hooks/use-file-preview';
import { cn } from '@/lib/utils';
import {
  MAX_QUOTE_ITEMS,
  type DraftQuoteItem,
  type ItemOptionsPatch,
} from '../api/quotes-api';
import { useCatalog, type Catalog } from '../hooks/use-catalog';
import type { ItemPriceState } from '../hooks/use-choice-prices';
import {
  NO_PRICE,
  PRICE_LOADING,
  type MaterialPrice,
  type MaterialPriceCache,
} from '../hooks/use-material-prices';
import { useDraftQuote } from '../hooks/use-draft-quote';
import {
  useEstimatePreview,
  type EstimatePreviewState,
} from '../hooks/use-estimate-preview';
import { useFinalizeGate } from '../hooks/use-finalize-gate';
import { useQuoteEvents } from '../hooks/use-quote-events';
import { useSpecAttachment } from '../hooks/use-spec-attachment';
import { itemConditionsLine } from '../utils/chat-reply';
import { copyableOptions } from '../utils/item-options';
import {
  itemEstimateView,
  totalEstimateView,
  type ItemEstimateView,
  type TotalEstimateView,
} from '../utils/live-estimate';
import {
  isAnalyzing,
  itemReadiness,
  readinessSummary,
  type ItemReadiness,
} from '../utils/item-readiness';
import { decodeQuoteNo } from '../utils/quote-route';
import { AssistantPanel, type AssistantTab } from './assistant-panel';
import { FileTabs } from './file-tabs';
import { FinalizeConfirm } from './finalize-confirm';
import { FinalizeStatus, finalizeStatusKind } from './finalize-status';
import { ItemConditions } from './item-conditions';
import { EstimateTotal } from './live-estimate';
import { QuoteLoadError } from './quote-load-error';
import { QuoteSteps } from './quote-steps';
import { RemoveItemConfirm } from './remove-item-confirm';
import { RetryAlert } from './retry-alert';
import { SpecAttachment } from './spec-attachment';
import { UploadNextStep } from './upload-next-step';

/** 수량이 빈 품목에 채우는 기본 수량 */
const DEFAULT_QUANTITY = 1;

/**
 * 02 모델 준비 · 제작 조건 (F1-06, F2-01, F1-04는 P1, 와이어프레임 v1.1 QuoteNew · QuoteNewConditions).
 * 왼쪽은 모델 미리보기, 오른쪽은 제작 조건.
 * 제작 조건 단계에는 AI 대화 · 입력창이 없고 고객이 조건을 직접 고른다. 첫 화면 글(requestText)도 해석하지 않는다
 * (2026-11-14 2차 QA 38번. 조건 해석 API는 서버에 남기고 화면에서만 부르지 않는다). 파일마다 조건을 고르면 바로 저장하고,
 * 모든 파일이 준비되면 조건을 바꿀 때마다 예상 금액을 다시 계산해 보이고(F2-06), 견적 받기(finalize) → 견적서(/quotes/[quoteNo])로 간다.
 * 선택 파일의 3D 미리보기는 파일 API에 연결하고 치수는 기존 분석 조회 결과를 쓴다 (S15P31D110-56)
 */
export function QuoteEdit() {
  const sessionStatus = useSessionStore((state) => state.status);
  const userId = useSessionStore((state) => state.user?.publicId);
  const viewerScope = `${sessionStatus}:${userId ?? ''}`;
  const sessionReady = sessionStatus !== 'loading';
  const { quoteNo: rawQuoteNo } = useParams<{ quoteNo: string }>();
  const quoteNo = decodeQuoteNo(rawQuoteNo);
  // 가져오기 완료·로그아웃·계정 변경 뒤에는 견적도 새 권한으로 다시 읽습니다.
  return (
    <QuoteEditBody
      key={JSON.stringify([quoteNo, viewerScope])}
      quoteNo={quoteNo}
      viewerScope={viewerScope}
      sessionReady={sessionReady}
    />
  );
}

type SessionProps = {
  quoteNo: string;
  viewerScope: string;
  sessionReady: boolean;
};

/**
 * 02 제작 조건 제목 줄. 01 첫 화면과 같은 자리: 넓은 화면은 단계 표시를 제목 오른쪽, 좁으면 위.
 * 자동으로 넘어온 뒤 할 일을 제목이 말한다. 불러오는 중 · 실패에도 같은 자리에 두어 화면이 뛰지 않게 한다
 */
function EditHeading() {
  return (
    <div className="flex flex-col gap-3 xl:flex-row-reverse xl:items-center xl:justify-between xl:gap-8">
      <QuoteSteps current="conditions" className="py-0" />
      {/* 휴대폰은 제목을 한 줄(22px)로 두어 첫 화면에 조건이 더 보이게 한다 */}
      <h1 className="text-section md:text-page">
        조건을 고르고 견적을 받아주세요
      </h1>
    </div>
  );
}

/** 불러오는 중 · 불러오기 실패 화면. 제목 줄과 위 여백을 본 화면과 맞춘다 */
function EditFrame({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <div className="grid gap-6 pt-6 md:pt-10 lg:pt-6">
      <EditHeading />
      {children}
    </div>
  );
}

type Draft = ReturnType<typeof useDraftQuote>;
type DraftQuote = NonNullable<Draft['quote']>;
type Items = DraftQuote['items'];
type Uploads = ReturnType<typeof useModelUploads>;
type FileAnalyses = ReturnType<typeof useFileAnalyses>;
/** 파일 분석 조회 결과 중 미리보기 · 치수가 읽는 값 */
type AnalysesView = Pick<
  FileAnalyses,
  'analyses' | 'unavailable' | 'inaccessible'
>;
type Reanalysis = ReturnType<typeof useReanalyze>;
type SpecState = ReturnType<typeof useSpecAttachment>;
type FinalizeGate = ReturnType<typeof useFinalizeGate>;
type ReadinessSummary = ReturnType<typeof readinessSummary>;
type ItemEntry = { item: DraftQuoteItem; readiness: ItemReadiness };
type MadeView = { fileId: string; version: ModelVersion };
type CopyOptions = { fileId: string; patch: ItemOptionsPatch };

/** 첫 화면에서 확정한 말로 만든 모델의 결과. 결과가 있는 작업만 둔다 */
function useMadeView(made: MadeModel | null) {
  const [madeView, setMadeView] = useState<MadeView | null>(null);
  useEffect(() => {
    if (!made) return;
    let live = true;
    fetchModelJob(made.jobId)
      .then((job) => {
        if (live && hasResult(job))
          setMadeView({ fileId: made.fileId, version: { job, base: null } });
      })
      // 읽지 못하면 파일 미리보기의 안내를 그대로 쓴다
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [made]);
  return madeView;
}

/** 바꾼 새 품목이 견적에 보이면 옛 품목 조건을 한 번 저장한다 */
function useCopyOptions(
  copyOptionsRef: RefObject<CopyOptions | null>,
  quote: Draft['quote'],
  updateItem: Draft['updateItem'],
) {
  useEffect(() => {
    const pending = copyOptionsRef.current;
    if (!pending) return;
    const added = quote?.items.find(
      (item) => item.file.fileId === pending.fileId,
    );
    if (!added) return;
    copyOptionsRef.current = null;
    updateItem(added.itemNo, pending.patch);
  }, [copyOptionsRef, quote, updateItem]);
}

/**
 * 수량이 빈 품목(새로 넣은 파일)은 1개로 채워 저장한다. 고객이 따로 고르지 않아도 금액을 바로 계산한다.
 * 품목마다 한 번만 보낸다(저장이 실패해도 다시 보내며 맴돌지 않게).
 */
function useDefaultQuantity(
  quote: Draft['quote'],
  updateItem: Draft['updateItem'],
) {
  const quantityDefaulted = useRef(new Set<number>());
  const fillQuantity = useEffectEvent((itemNo: number) => {
    updateItem(itemNo, { quantity: DEFAULT_QUANTITY });
  });
  useEffect(() => {
    for (const item of quote?.items ?? []) {
      if (
        item.options.quantity !== null ||
        quantityDefaulted.current.has(item.itemNo)
      )
        continue;
      quantityDefaulted.current.add(item.itemNo);
      fillQuantity(item.itemNo);
    }
  }, [quote]);
}

/**
 * 품목이 없는 견적(올리던 파일까지 다 뺐거나, 예전에 파일 없이 만든 빈 견적을 열었다)은 버리고 첫 화면으로 간다.
 * 모델 준비는 첫 화면에서 하므로 이 화면에는 빈 견적이 남지 않는다 (3차 QA 1번, 4차 QA 4번)
 */
function useDiscardEmpty(
  state: { loaded: boolean; itemCount: number; uploadCount: number },
  leavingRef: RefObject<boolean>,
  discard: () => void,
) {
  const emptyQuote =
    state.loaded && state.itemCount === 0 && state.uploadCount === 0;
  const discardEmpty = useEffectEvent(() => {
    if (leavingRef.current) return;
    leavingRef.current = true;
    discard();
  });
  useEffect(() => {
    if (emptyQuote) discardEmpty();
  }, [emptyQuote]);
}

/** 견적의 품목. 불러오기 전에는 비운다 */
function itemsOf(quote: Draft['quote']): Items {
  return quote?.items ?? [];
}

/** 견적에 붙인 사양서 */
function specFileOf(quote: Draft['quote']) {
  return quote?.specFile ?? null;
}

/** 고른 품목. 고른 번호가 없거나 빠졌으면 첫 품목 */
function selectedItemOf(items: Items, selectedNo: number | undefined) {
  return items.find((i) => i.itemNo === selectedNo) ?? items[0];
}

/** 고른 품목의 자리. 품목이 없으면 -1 */
function indexOfItem(items: Items, selected: DraftQuoteItem | undefined) {
  return selected ? items.indexOf(selected) : -1;
}

/** 견적 받기 전 확인 창에 보일 파일 이름 */
function fileNameOf(items: Items, itemNo: number) {
  return items.find((item) => item.itemNo === itemNo)?.file.name ?? undefined;
}

/** 빼면 견적이 지워지는 마지막 파일인지. 다시 올릴 파일이 남아 있으면(keepQuote) 견적을 둔다 */
function isLastItem(itemCount: number, keepQuote: boolean) {
  return itemCount <= 1 && !keepQuote;
}

/** 파일 칸 '제작 조건 고르기'를 한 번에 하나만 돌린다(다시 그리기 전에 두 번 눌려도) */
function startStaging(
  runningRef: RefObject<boolean>,
  startTransition: TransitionStartFunction,
  run: () => Promise<void>,
) {
  if (runningRef.current) return;
  runningRef.current = true;
  startTransition(async () => {
    try {
      await run();
    } finally {
      runningRef.current = false;
    }
  });
}

/** 그 파일이 들어온 품목 */
function itemOfFile(items: Items, fileId: string | null) {
  return items.find((item) => item.file.fileId === fileId);
}

/** 파일 칸 칩 키('item:품목 번호')에 해당하는 이미 넣은 품목 */
function itemOfChip(items: Items, key: string | undefined) {
  return items.find((item) => `item:${item.itemNo}` === key);
}

/** 다시 분석 실패 문구는 그 파일이 다시 분석에 들어가면 거둔다. 남겨 두면 다시 실패했을 때 지난 문구가 버튼을 막는다 (렌더 중 상태 맞추기) */
function clearRestartedErrors(
  reanalysis: Reanalysis,
  analyses: FileAnalyses['analyses'],
) {
  for (const fileId of Object.keys(reanalysis.errors)) {
    const analysis = analyses[fileId];
    if (analysis && isAnalyzing(analysis)) reanalysis.clear(fileId);
  }
}

/** 분석이 대기 · 실행 중인 파일이 있는지 */
function anyAnalyzing(items: Items, analyses: FileAnalyses['analyses']) {
  return items.some((item) => {
    const analysis = analyses[item.file.fileId];
    return analysis !== undefined && isAnalyzing(analysis);
  });
}

/** 사양서를 붙이거나 떼면 서버의 검토 판정이 바뀐다 (사양서를 읽지 않으면 운영자 확인) */
function specKey(spec: SpecState['spec']) {
  return spec ? `${spec.fileId}:${spec.interpreted}` : '';
}

/** 파일 칸 칩: 이미 넣은 파일 뒤에 더 고른 파일. 이미 넣은 파일은 'item:품목 번호' 키로 둔다 */
function prepChipsOf(items: Items, uploadItems: UploadItem[]): UploadItem[] {
  return [
    ...items.map((item) => ({
      key: `item:${item.itemNo}`,
      name: item.file.name,
      sizeBytes: 0,
      status: 'done' as const,
      progress: 1,
      fileId: item.file.fileId,
      message: null,
    })),
    ...uploadItems,
  ];
}

/** 파일 칸에서 보이는 칩. 고른 칩이 없으면 마지막 칩 */
function heldChipOf(chips: UploadItem[], pick: string | null) {
  return chips.find((chip) => chip.key === pick) ?? chips.at(-1) ?? null;
}

/**
 * 확정한 모델 파일의 분석이 끝나기 전에는 확정할 때 보던 모양을 그대로 보인다.
 * 큰 파일은 분석 전에 원본을 열지 않아 '미리보기가 준비된 뒤 볼 수 있어요'가 떴다 (3차 QA 2번)
 * 분석을 읽지 못했으면(unavailable · inaccessible) 파일 미리보기의 안내 · 다시 시도를 보이게 넘긴다
 */
function madeVersionShown(
  madeView: MadeView | null,
  fileId: string | undefined,
  files: AnalysesView,
): ModelVersion | null {
  if (madeView === null || fileId === undefined) return null;
  if (madeView.fileId !== fileId) return null;
  if (files.unavailable.has(fileId) || files.inaccessible.has(fileId))
    return null;
  return previewRevision(files.analyses[fileId]) === 'pending'
    ? madeView.version
    : null;
}

/** 확정할 때 보던 말로 만든 모델 모양 */
function renderMadeStage(version: ModelVersion, unit: LengthUnit) {
  return (
    <GenResultStage
      versions={[version]}
      selected={0}
      renderViewer={renderJobViewer}
      unit={unit}
    />
  );
}

/** 고른 파일의 분석 · 읽지 못함 상태. 고른 파일이 없으면 모두 비운다 */
function fileStateOf(fileId: string | undefined, files: AnalysesView) {
  if (fileId === undefined)
    return { analysis: undefined, inaccessible: false, unavailable: false };
  return {
    analysis: files.analyses[fileId],
    inaccessible: files.inaccessible.has(fileId),
    unavailable: files.unavailable.has(fileId),
  };
}

/** 고른 파일의 이 파일 예상 금액 */
function selectedEstimateOf(
  estimate: EstimatePreviewState,
  selected: DraftQuoteItem | undefined,
  entry: ItemEntry | undefined,
) {
  if (!selected || !entry) return null;
  return itemEstimateView(estimate, selected, entry.readiness);
}

/**
 * 재질 금액은 이 모델 금액이다. 파일이 하나면 합계 미리보기의 합계(부가세 포함)가 곧 그 금액이라 따로 부르지 않고,
 * 여럿이면 재질 칸이 고른 재질도 따로 부른다 (2026-11-13 QA 87번)
 */
function singleItemPrice(
  itemCount: number,
  pending: boolean,
  selectedEstimate: ItemEstimateView | null,
  totalView: TotalEstimateView,
): MaterialPrice | undefined {
  if (itemCount !== 1) return undefined;
  if (selectedEstimate?.kind !== 'price' || totalView?.kind !== 'total')
    return pending ? PRICE_LOADING : NO_PRICE;
  return selectedEstimate.updating
    ? PRICE_LOADING
    : { kind: 'price', amount: totalView.summary.totalWithVat };
}

/** 합계가 없어지면(실패 · 분석 중) 자세히도 닫는다. 다시 합계가 와도 저절로 펼쳐지지 않게 */
function detailWithoutTotal(detailOpen: boolean, totalView: TotalEstimateView) {
  return detailOpen && totalView?.kind !== 'total';
}

/** 재질 · 되물음 선택지 금액은 분석이 끝난 파일만 계산한다. 다른 파일이 분석 중이면 끝난 뒤 부른다(합계가 바뀌어서) */
function itemPriceState(
  items: Items,
  analyses: FileAnalyses['analyses'],
  itemNo: number | undefined,
): ItemPriceState {
  const item = items.find((i) => i.itemNo === itemNo);
  const analysis = item && analyses[item.file.fileId];
  if (
    analysis === undefined ||
    analysis.status === 'QUEUED' ||
    analysis.status === 'RUNNING'
  )
    return 'waiting';
  return analysis.status === 'SUCCEEDED' && analysis.computable !== false
    ? 'ready'
    : 'off';
}

/**
 * 조건 칸 대신 둘 안내: 모델 준비 동안은 조건을 고르지 않는다(다음 할 일은 파일 칸 아래 '제작 조건 고르기').
 * 말로 만드는 모양은 아직 견적 품목이 아니다. 읽지 못한 파일은 견적을 받을 수 없어 조건 칸을 두지 않는다
 * (못 쓰는 칸을 잠가 두면 칸 안에 누를 것이 없어 키보드로 내려 볼 수도 없다. 바꾸는 버튼은 미리보기 자리에 있다)
 */
function conditionsNoteOf(readiness: ItemReadiness | undefined) {
  if (readiness === 'replace') return '파일을 바꾸면 조건을 고를 수 있어요';
  return null;
}

/** '다음 모델': 고른 파일 다음 파일을 고른다(마지막이면 처음으로) */
function selectNextItem(
  items: Items,
  selectedIndex: number,
  select: (itemNo: number) => void,
) {
  const next = items[(selectedIndex + 1) % items.length];
  if (next) select(next.itemNo);
}

/** 파일 칸 칩 빼기: 이미 넣은 파일은 빼기 확인 창으로, 더 고른 파일은 바로 뺀다 */
function removePrepChip(
  items: Items,
  key: string,
  openRemove: (item: DraftQuoteItem) => void,
  uploads: Uploads,
) {
  const item = itemOfChip(items, key);
  if (item) openRemove(item);
  else uploads.remove([key]);
}

/** 올린 파일을 품목으로 넣을 때 읽고 바꾸는 견적 · 업로드 · 파일 바꾸기 상태 */
type AddUploadedContext = {
  draft: Draft;
  uploads: Uploads;
  replacing: RefObject<Map<string, number>>;
  draftItemsRef: RefObject<Items>;
  copyOptions: RefObject<CopyOptions | null>;
  previewRef: RefObject<HTMLDivElement | null>;
  setAddedFileId: (fileId: string) => void;
};

// 올린 파일을 품목으로 넣고, 넣었으면 업로드 목록에서 뺀다. 넣지 못하면 그 파일을 실패로 두어 다시 시도(처음부터 올리기)할 수 있게 한다
async function addUploadedFile(
  ctx: AddUploadedContext,
  fileId: string,
  key: string,
) {
  const added = await ctx.draft.addFile(fileId);
  if (!added) {
    ctx.uploads.fail(key, '견적에 넣지 못했어요. 다시 시도해주세요.');
    return false;
  }
  ctx.uploads.remove([key]);
  const oldNo = ctx.replacing.current.get(key);
  if (oldNo === undefined) return true;
  // 새 파일이 들어온 뒤에 옛 품목을 빼서, 빼기가 실패해도 새 파일은 남는다. 새 칩을 고르고, 고객이 정해 둔 조건(재질 · 수량 · 후처리)을 옮긴다
  ctx.replacing.current.delete(key);
  ctx.setAddedFileId(fileId);
  const old = ctx.draftItemsRef.current.find((item) => item.itemNo === oldNo);
  if (old)
    ctx.copyOptions.current = { fileId, patch: copyableOptions(old.options) };
  ctx.draft.removeItem(oldNo).then((result) => {
    if (result.status !== 'removed' && result.status !== 'gone') return;
    focusChosenChipLater(ctx.previewRef);
  });
  return true;
}

// 누른 '다른 파일로 바꾸기'가 사라져 포커스가 빠졌으면 새로 고른 칩으로 옮긴다(고객이 옮긴 포커스는 두고)
function focusChosenChipLater(previewRef: RefObject<HTMLDivElement | null>) {
  requestAnimationFrame(() => {
    if (document.activeElement !== document.body) return;
    previewRef.current?.querySelector<HTMLElement>('[aria-current]')?.focus();
  });
}

// 파일 칸 '제작 조건 고르기': 더 고른 파일을 이때 올려 품목으로 넣는다. 올리지 못한 파일은 칩에 남겨 다시 올리거나 뺀다
async function addStagedFiles(
  uploads: Uploads,
  addUploaded: (fileId: string, key: string) => Promise<boolean>,
) {
  const ready = await uploads.uploadSelected();
  if (ready === null) return;
  let complete = true;
  for (const { fileId, key } of ready) {
    if (!(await addUploaded(fileId, key))) complete = false;
  }
  if (complete) uploads.removeProblems();
}

/** 읽지 못한 파일 바꾸기: 고른 파일 하나를 파일 칸에 올리고, 올리는 파일 key에 바꿀 품목 번호를 둔다 */
function queueReplacement(
  event: ChangeEvent<HTMLInputElement>,
  replaceTarget: RefObject<number | null>,
  uploads: Uploads,
  replacing: RefObject<Map<string, number>>,
) {
  const file = event.currentTarget.files?.[0];
  event.currentTarget.value = '';
  const target = replaceTarget.current;
  replaceTarget.current = null;
  if (!file || target === null) return;
  // 바꾸기는 개수가 늘지 않아 파일 상한(MAX_QUOTE_ITEMS)에서도 자리를 하나 더 내준다
  // 바꿀 파일도 파일 칸에서 단위를 확인한 뒤 올린다 (4차 QA 9번)
  for (const key of uploads.add([file], 1)) replacing.current.set(key, target);
}

/** 빼기 확인 창에서 '빼기'를 누를 때 읽고 바꾸는 상태 */
type RemoveContext = {
  removing: DraftQuoteItem | null;
  items: Items;
  keepQuote: boolean;
  selectedNo: number | undefined;
  removeInFlight: RefObject<boolean>;
  leaving: RefObject<boolean>;
  focusAfterRemove: RefObject<number | 'empty' | null>;
  removeItem: Draft['removeItem'];
  setRemovePending: (pending: boolean) => void;
  setRemoveError: (message: string | null) => void;
  setSelectedNo: (itemNo: number | undefined) => void;
  setRemoving: (item: DraftQuoteItem | null) => void;
};

// 파일 빼기: 고른 탭이 빠지면 오른쪽 이웃(없으면 왼쪽)을 고른다
async function confirmRemoveItem(ctx: RemoveContext) {
  // 다시 그리기 전에 두 번 눌려도 한 번만 보낸다
  if (!ctx.removing || ctx.removeInFlight.current) return;
  ctx.removeInFlight.current = true;
  const { itemNo } = ctx.removing;
  const index = ctx.items.findIndex((i) => i.itemNo === itemNo);
  const neighbor = ctx.items[index + 1] ?? ctx.items[index - 1];
  ctx.setRemovePending(true);
  ctx.setRemoveError(null);
  // 마지막 품목을 빼면 서버가 견적을 지우고 첫 화면으로 간다. 아래 빈 견적 버리기가 다시 보내지 않게 한다
  if (isLastItem(ctx.items.length, ctx.keepQuote)) ctx.leaving.current = true;
  const result = await ctx.removeItem(itemNo, { keepQuote: ctx.keepQuote });
  if (result.status !== 'removed') ctx.leaving.current = false;
  ctx.removeInFlight.current = false;
  ctx.setRemovePending(false);
  if (result.status === 'failed') {
    ctx.setRemoveError(result.message);
    return;
  }
  // 이미 빠져 있었던 것(404)도 뺀 것과 같이 이웃을 고른다. 견적을 받은 요청(409)은 견적서로 간다
  if (result.status !== 'reloaded') {
    if (ctx.selectedNo === itemNo) ctx.setSelectedNo(neighbor?.itemNo);
    ctx.focusAfterRemove.current = neighbor?.itemNo ?? 'empty';
  }
  ctx.setRemoving(null);
}

/** 뺀 뒤 포커스를 둘 곳: 이웃 탭, 남은 파일이 없으면('empty') '파일 선택' */
function removeFocusTarget(
  preview: HTMLDivElement | null,
  target: number | 'empty',
) {
  if (target === 'empty') return preview?.querySelector<HTMLElement>('button');
  return preview?.querySelector<HTMLElement>(`[data-item-no="${target}"]`);
}

/** 빼기 확인 창이 닫힐 때 뺀 탭 대신 이웃 탭으로 포커스를 옮긴다 */
function focusAfterRemoveClose(
  event: Event,
  focusAfterRemove: RefObject<number | 'empty' | null>,
  previewRef: RefObject<HTMLDivElement | null>,
) {
  const target = focusAfterRemove.current;
  focusAfterRemove.current = null;
  if (target === null) return;
  const element = removeFocusTarget(previewRef.current, target);
  if (!element) return;
  event.preventDefault();
  element.focus();
}

/** 확인 창이 닫히면 띄운 품목을 비운다 */
function onDialogClosed(close: () => void) {
  return (open: boolean) => {
    if (!open) close();
  };
}

function QuoteEditBody({
  quoteNo,
  viewerScope,
  sessionReady,
}: Readonly<SessionProps>) {
  const draft = useDraftQuote(quoteNo);
  // 사양서 첨부 (F1-04, docs/screens.md 5장 63번)
  const spec = useSpecAttachment({
    spec: specFileOf(draft.quote),
    setSpecFile: draft.setSpecFile,
    markSpecInterpreted: draft.markSpecInterpreted,
  });
  const [selectedNo, setSelectedNo] = useState<number>();
  // 휴대폰 재질 줄에서 받은 금액. 품목을 바꿔 조건 칸이 다시 그려져도 같은 조건은 다시 부르지 않는다 (docs/screens.md 5장 60번)
  const [materialPrices] = useState<MaterialPriceCache>(() => new Map());
  const uploadUnit = useUploadUnit();
  // 표시 환산으로 다음 파일의 원본 단위까지 바뀌지 않게 한다 (4차 QA 6).
  const [displayUnit, setDisplayUnit] = useState<LengthUnit>();
  const unit = displayUnit ?? uploadUnit;
  // 아래 바 금액 자세히 (좁은 화면에서는 아래 바를 펼친다)
  const [detailOpen, setDetailOpen] = useState(false);
  // 제작 조건 단계는 조건 칸 하나다 (2026-11-14 2차 QA 38번)
  const [tab, setTab] = useState<AssistantTab>('conditions');
  // 읽지 못한 파일 바꾸기: 고른 파일 하나를 올려 품목으로 넣은 뒤 옛 품목을 뺀다. 올리는 파일 key → 바꿀 품목 번호
  const replaceInput = useRef<HTMLInputElement>(null);
  const replaceTarget = useRef<number | null>(null);
  const replacing = useRef(new Map<string, number>());
  // 바꾼 새 품목에 옮길 옛 품목 조건. 새 품목이 견적에 보이면 저장한다(아래 효과)
  const copyOptions = useRef<CopyOptions | null>(null);
  // 빼기 확인 창에 띄운 품목 · 빼는 중 · 창 안 실패 문구
  const [removing, setRemoving] = useState<DraftQuoteItem | null>(null);
  const [removePending, setRemovePending] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  // 뺀 뒤 확인 창이 닫히면 포커스를 옮길 탭 (뺀 탭은 없어져 ✕로 돌아갈 수 없다). 'empty'면 '파일 선택'
  const focusAfterRemove = useRef<number | 'empty' | null>(null);
  const removeInFlight = useRef(false);
  const previewRef = useRef<HTMLDivElement>(null);
  // 품목이 없어진 견적을 버리고 첫 화면으로 보낼 때 한 번만 보낸다(마지막 품목 빼기는 서버가 지운다)
  const leaving = useRef(false);
  // 바꾼 파일 · 확정한 말로 만든 모델이 견적에 들어오면 그 칩을 고른다
  const [addedFileId, setAddedFileId] = useState<string | null>(null);
  // 첫 화면에서 확정한 말로 만든 모델. 큰 파일은 서버 분석이 끝나야 미리보기가 열려, 그동안 확정할 때 보던 모양을 보인다 (3차 QA 2번, 4차 QA 4번)
  const [made] = useState(() => readMadeModel(quoteNo));
  const madeView = useMadeView(made);
  // 고를 수 있는 재질 · 후처리 목록. 효과 순서를 지키려고 말로 만든 모델 효과 뒤에 둔다
  const { catalog, error: catalogError, retry: retryCatalog } = useCatalog();

  const items = itemsOf(draft.quote);
  // 비동기 콜백(파일 바꾸기)이 그때의 품목을 읽는다
  const draftItemsRef = useRef(items);
  useEffect(() => {
    draftItemsRef.current = items;
  });
  useCopyOptions(copyOptions, draft.quote, draft.updateItem);
  const selected = selectedItemOf(items, selectedNo);
  // 바꾼 파일이 품목으로 들어오면 그 탭을 고른다 (렌더 중 상태 맞추기)
  const addedItem = itemOfFile(items, addedFileId);
  if (addedItem) {
    setAddedFileId(null);
    setSelectedNo(addedItem.itemNo);
  }
  const {
    analyses,
    unavailable,
    inaccessible,
    retry: retryAnalyses,
    refresh: refreshAnalyses,
    restart: restartAnalysis,
  } = useFileAnalyses(
    items.map((i) => i.file.fileId),
    viewerScope,
    sessionReady,
  );
  const files: AnalysesView = { analyses, unavailable, inaccessible };
  // 분석하지 못한 파일 다시 분석 (S15P31D110-285). 다시 분석 중에는 준비 상태가 '분석 중'이 되어 견적 받기를 막고,
  // 끝나면 준비 상태가 바뀌어 예상 금액 · 재질 금액을 다시 계산한다
  const reanalysis = useReanalyze(restartAnalysis);
  clearRestartedErrors(reanalysis, analyses);
  const entries = items.map((item) => ({
    item,
    readiness: itemReadiness(
      item,
      analyses[item.file.fileId],
      unavailable.has(item.file.fileId),
    ),
  }));
  const summary = readinessSummary(
    entries.map((e) => ({ name: e.item.file.name, readiness: e.readiness })),
  );

  useDefaultQuantity(draft.quote, draft.updateItem);
  // 더 고른 · 바꿀 파일은 바로 올리지 않는다. 파일 칸에서 파일마다 원본 단위를 확인하고 '제작 조건 고르기'를 누르면 올려 품목으로 넣는다 (4차 QA 9번)
  const addingHeldNow = useRef(false);
  const [addingHeld, startAddingHeld] = useTransition();
  const uploads = useModelUploads({
    maxFiles: MAX_QUOTE_ITEMS - items.length,
    limitMessage: `견적 하나에 파일은 ${MAX_QUOTE_ITEMS}개까지 넣을 수 있어요.`,
  });
  const addUploaded = (fileId: string, key: string) =>
    addUploadedFile(
      {
        draft,
        uploads,
        replacing,
        draftItemsRef,
        copyOptions,
        previewRef,
        setAddedFileId,
      },
      fileId,
      key,
    );
  // 준비된 파일이 있으면 화면 조건으로 가격을 미리 계산해 예상 금액을 보인다. 분석 중 · 재질 · 수량이 빈 파일은 빼고 계산한다.
  // 저장 · 올리기를 기다리지 않는다(견적 받기는 저장 · 올리기가 끝나야 눌린다).
  // 다만 재질 · 수량이 빈 파일이 있으면 서버가 저장된 값으로 계산해서, 저장 중에는 끝난 뒤 부른다
  const estimate = useEstimatePreview(
    draft.quote,
    entries.map((e) => e.readiness),
    summary.estimable,
    draft.saving,
    specKey(spec.spec),
  );
  // 운영자 확인 미리 안내는 모든 파일이 준비된 뒤에만 보인다. 분석 중인 파일은 검토 사유로 세지 않아 끝나면 바뀔 수 있다(docs/api.md 5장 estimate)
  const review = summary.allReady ? estimate.preview : null;
  // 검토 대상이면 견적 받기 전에 한 번 더 묻는다. 판정을 기다리는 동안에는 조건을 고치지 못하게 잠근다
  const gate = useFinalizeGate(estimate, draft.finalize);
  const locked = draft.finalizing || gate.checking;
  // 분석이 대기 · 실행 중인 동안 견적 변경 신호를 열어 두고, 분석 완료 · 실패 신호를 받으면 3초를 기다리지 않고 바로 다시 읽는다.
  // 3초 다시 읽기는 신호를 놓칠 때를 대비해 그대로 둔다 (docs/api.md 5장 GET /quotes/{quoteNo}/events)
  const analysisRunning = anyAnalyzing(items, analyses);
  useQuoteEvents(quoteNo, sessionReady && analysisRunning, refreshAnalyses);
  const addFiles = (picked: File[]) => uploads.add(picked);
  // 말로 만들기 · 모델 준비는 첫 화면(/quote/new)에서 한다 (4차 QA 4번).
  // 더 고른 파일이 있는 동안만 미리보기 자리를 파일 칸으로 바꿔 단위를 확인한다(대화 없음, 4차 QA 9번).
  // 그동안은 파일 칸(ModelDropZone)이 화면 끌어다 놓기를 맡는다 (두 번 받지 않게)
  const staging = uploads.items.length > 0;
  const { dragging } = useWindowFileDrop(
    addFiles,
    !locked && !addingHeld && !staging,
  );
  const [heldPick, setHeldPick] = useState<string | null>(null);
  const prepChips = prepChipsOf(items, uploads.items);
  const heldShown = heldChipOf(prepChips, heldPick);
  const heldItem = itemOfChip(items, heldShown?.key);
  const selectedMade = madeVersionShown(madeView, selected?.file.fileId, files);
  const heldMade = madeVersionShown(madeView, heldItem?.file.fileId, files);

  useDiscardEmpty(
    {
      loaded: draft.quote !== null,
      itemCount: items.length,
      uploadCount: uploads.items.length,
    },
    leaving,
    draft.discardEmpty,
  );

  const reloadQuote = () => {
    draft.reload();
  };
  if (draft.loadError) {
    return (
      <EditFrame>
        <QuoteLoadError {...draft.loadError} onRetry={reloadQuote} />
      </EditFrame>
    );
  }
  if (!draft.quote) {
    return (
      <EditFrame>
        <output className="block py-12 text-body text-muted-foreground">
          견적을 불러오는 중이에요
        </output>
      </EditFrame>
    );
  }

  const quote = draft.quote;
  const selectedIndex = indexOfItem(items, selected);
  const selectedEntry = entries[selectedIndex];
  const selectedEstimate = selectedEstimateOf(
    estimate,
    selected,
    selectedEntry,
  );
  const totalView = totalEstimateView(estimate);
  const selectedPrice = singleItemPrice(
    items.length,
    estimate.pending,
    selectedEstimate,
    totalView,
  );
  if (detailWithoutTotal(detailOpen, totalView)) setDetailOpen(false);
  const goNext = () => {
    selectNextItem(items, selectedIndex, setSelectedNo);
  };
  const pickItem = (itemNo: number) => {
    setSelectedNo(itemNo);
  };
  const openRemove = (item: DraftQuoteItem) => {
    setRemoveError(null);
    setRemoving(item);
  };
  const removeChip = (key: string) => {
    removePrepChip(items, key, openRemove, uploads);
  };
  const finishStaging = () => {
    startStaging(addingHeldNow, startAddingHeld, () =>
      addStagedFiles(uploads, addUploaded),
    );
  };
  const openReplace = (itemNo: number) => {
    replaceTarget.current = itemNo;
    replaceInput.current?.click();
  };
  const onReplaceFile = (event: ChangeEvent<HTMLInputElement>) => {
    queueReplacement(event, replaceTarget, uploads, replacing);
  };
  // 마지막 파일을 빼도 견적을 지우지 않는 때: 올리는 · 넣는 중이거나 실패해 다시 올릴 파일이 남아 있다
  // (견적이 지워지면 그 파일을 넣을 곳이 없어 /quote/new로 가며 사라진다)
  const keepQuote = uploads.items.length > 0;
  const confirmRemove = () =>
    confirmRemoveItem({
      removing,
      items,
      keepQuote,
      selectedNo: selected?.itemNo,
      removeInFlight,
      leaving,
      focusAfterRemove,
      removeItem: draft.removeItem,
      setRemovePending,
      setRemoveError,
      setSelectedNo,
      setRemoving,
    });
  const focusAfterClose = (event: Event) => {
    focusAfterRemoveClose(event, focusAfterRemove, previewRef);
  };

  return (
    // 내용이 짧아도(분석 실패 등) 아래 바가 화면 바닥에 붙게 머리글(휴대폰 57px · 넓은 화면 65px)을 뺀 높이를 채운다
    <div className="flex min-h-[calc(100dvh-3.5625rem)] flex-col gap-6 pt-6 md:min-h-[calc(100dvh-4.0625rem)] md:pt-10 lg:pt-6">
      <EditHeading />

      {/* 넓은 화면은 오른쪽 칸 안에서 조건을 내려 보며, 왼쪽은 파일·치수·첨부 줄을 두고 뷰어가 남은 높이를 채운다.
          휴대폰은 위에서부터 모델 칩 → 미리보기 → 치수 → 단위 → 탭으로 쌓고, 두 칸 모두 틀 없이 화면 끝까지 채운다
          (와이어프레임 v1.1 QuoteNewMobile, docs/ui-rules.md 7.3, docs/screens.md 5장 58번)
          넓은 화면의 높이는 두 칸을 감싼 이 틀에 둔다. 오른쪽 칸에만 두면 확정한 모델 미리보기처럼 왼쪽 내용이 길 때
          왼쪽만 늘어나 두 칸 높이가 어긋난다. 크기는 파일을 올리는 첫 화면(QuoteStart, 이어 할 견적 줄이 접힌 때)과 같게 둔다 (4차 QA 1번) */}
      <div className="grid gap-6 lg:h-[clamp(32rem,calc(100dvh-17rem),48rem)] lg:grid-cols-[minmax(0,1fr)_minmax(0,28.75rem)]">
        <div ref={previewRef} className="contents">
          {staging ? (
            <StagingZone
              heldShown={heldShown}
              heldItem={heldItem}
              heldMade={heldMade}
              prepChips={prepChips}
              uploads={uploads}
              itemCount={items.length}
              unit={unit}
              files={files}
              onRetryAnalysis={retryAnalyses}
              sessionReady={sessionReady}
              viewerScope={viewerScope}
              disabled={locked || addingHeld}
              creating={addingHeld}
              onFiles={addFiles}
              onSelectChip={setHeldPick}
              onRemoveChip={removeChip}
              onItemRenamed={reloadQuote}
              onNext={finishStaging}
            />
          ) : (
            <SelectedPreview
              entries={entries}
              selected={selected}
              selectedMade={selectedMade}
              unit={unit}
              files={files}
              onRetryAnalysis={retryAnalyses}
              reanalysis={reanalysis}
              locked={locked}
              uploadsBusy={uploads.busy}
              sessionReady={sessionReady}
              viewerScope={viewerScope}
              reviewItemNos={review?.itemNos}
              onSelect={pickItem}
              onRemove={openRemove}
              onRenamed={reloadQuote}
              replaceInputRef={replaceInput}
              onReplaceFile={onReplaceFile}
              onReplace={openReplace}
              onUnitChange={setDisplayUnit}
              spec={spec}
            />
          )}
        </div>

        <AssistantPanel
          // 제작 조건은 조건 목록 한 칸이다. AI 대화 · 입력창은 두지 않는다 (2026-11-14 2차 QA 38번, 4차 QA 4번)
          singleTab="conditions"
          // 휴대폰은 틀 없이 화면 끝까지 채우고 내용 높이대로 둔다 (docs/ui-rules.md 7.3)
          // 넓은 화면의 높이는 두 칸을 감싼 틀이 정하고, 이 칸은 그 높이로 늘어난다 (4차 QA 1번)
          className="max-md:-mx-4 max-md:min-h-0 max-md:rounded-none max-md:border-0 max-md:bg-background"
          tab={tab}
          onTabChange={setTab}
          chat={null}
          conditions={
            <ConditionsBody
              catalogError={catalogError}
              onRetryCatalog={retryCatalog}
              note={conditionsNoteOf(selectedEntry?.readiness)}
              selected={selected}
              catalog={catalog}
              quote={quote}
              totalView={totalView}
              updateItem={draft.updateItem}
              setDueDate={draft.setDueDate}
              priceable={
                itemPriceState(items, analyses, selected?.itemNo) === 'ready'
              }
              estimateFailed={estimate.failed}
              selectedPrice={selectedPrice}
              priceCache={materialPrices}
              disabled={locked}
            />
          }
          // 저장 실패는 어느 탭에서든 보이게 입력창 위에 둔다
          alert={
            draft.saveError && (
              <p
                role="alert"
                className="rounded-card bg-danger-bg p-3 text-label text-danger"
              >
                <Sentences text={draft.saveError} />
              </p>
            )
          }
        />
      </div>

      <QuoteEditFooter
        selected={selected}
        selectedIndex={selectedIndex}
        itemCount={items.length}
        catalog={catalog}
        requestedDueDate={quote.requestedDueDate}
        // 확정하지 않은 말로 만들기가 있으면 모델 준비에 머물러 아래 바가 없다. 아래 바는 견적 품목만 본다 (2차 QA 34번)
        summary={summary}
        review={review}
        estimate={estimate}
        totalView={totalView}
        detailOpen={detailOpen}
        onDetailOpenChange={setDetailOpen}
        onNext={goNext}
        gate={gate}
        finalizing={draft.finalizing}
        saving={draft.saving}
        finalizeError={draft.finalizeError}
        staging={staging}
        specBusy={spec.busy}
      />

      {dragging && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-4 z-20 grid place-items-center rounded-board border-2 border-dashed border-primary bg-background/80"
        >
          <p className="text-title font-semibold">놓으면 파일이 추가돼요</p>
        </div>
      )}

      <RemoveItemConfirm
        lastItem={isLastItem(items.length, keepQuote)}
        item={removing}
        pending={removePending}
        error={removeError}
        onOpenChange={onDialogClosed(() => {
          setRemoving(null);
        })}
        onConfirm={() => void confirmRemove()}
        onCloseAutoFocus={focusAfterClose}
      />

      <FinalizeConfirm
        open={gate.confirmOpen}
        onOpenChange={gate.setConfirmOpen}
        onConfirm={gate.confirm}
        reasons={gate.confirmReasons}
        itemCount={items.length}
        nameOf={(itemNo) => fileNameOf(items, itemNo)}
      />
    </div>
  );
}

type HeldStageProps = {
  chip: UploadItem;
  item: DraftQuoteItem | undefined;
  made: ModelVersion | null;
  unit: LengthUnit;
  files: AnalysesView;
  onRetryAnalysis: () => void;
  sessionReady: boolean;
  viewerScope: string;
  uploads: Uploads;
};

/** 파일 칸에서 고른 칩의 미리보기: 확정한 모델 모양 · 이미 넣은 파일 · 더 고른 파일 */
function HeldStage({
  chip,
  item,
  made,
  unit,
  files,
  onRetryAnalysis,
  sessionReady,
  viewerScope,
  uploads,
}: Readonly<HeldStageProps>) {
  if (made) return renderMadeStage(made, unit);
  if (item) {
    return (
      <FileModelViewer
        file={item.file}
        analysis={files.analyses[item.file.fileId]}
        inaccessible={files.inaccessible.has(item.file.fileId)}
        analysisUnavailable={files.unavailable.has(item.file.fileId)}
        onRetryAnalysis={onRetryAnalysis}
        enabled={sessionReady}
        scopeKey={viewerScope}
      />
    );
  }
  return (
    <UploadStage
      item={chip}
      file={uploads.fileOf(chip.key)}
      unit={uploads.unitOf(chip.key)}
      onRetry={uploads.retry}
    />
  );
}

type StagingZoneProps = {
  heldShown: UploadItem | null;
  heldItem: DraftQuoteItem | undefined;
  heldMade: ModelVersion | null;
  prepChips: UploadItem[];
  uploads: Uploads;
  itemCount: number;
  unit: LengthUnit;
  files: AnalysesView;
  onRetryAnalysis: () => void;
  sessionReady: boolean;
  viewerScope: string;
  disabled: boolean;
  creating: boolean;
  onFiles: (files: File[]) => void;
  onSelectChip: (key: string) => void;
  onRemoveChip: (key: string) => void;
  onItemRenamed: () => void;
  onNext: () => void;
};

/** 더 고른 파일이 있는 동안 미리보기 자리에 두는 파일 칸. 파일마다 원본 단위를 확인한 뒤 '제작 조건 고르기'로 넣는다 */
function StagingZone({
  heldShown,
  heldItem,
  heldMade,
  prepChips,
  uploads,
  itemCount,
  unit,
  files,
  onRetryAnalysis,
  sessionReady,
  viewerScope,
  disabled,
  creating,
  onFiles,
  onSelectChip,
  onRemoveChip,
  onItemRenamed,
  onNext,
}: Readonly<StagingZoneProps>) {
  return (
    <ModelDropZone
      unit={heldShown && !heldItem ? uploads.unitOf(heldShown.key) : undefined}
      unitDisabled={heldShown?.status !== 'selected'}
      onUnitChange={(value) => {
        if (heldShown) uploads.setUnit(heldShown.key, value);
      }}
      onFiles={onFiles}
      disabled={disabled}
      stage={
        heldShown && (
          <div className="relative flex min-h-0 flex-1 flex-col">
            <HeldStage
              chip={heldShown}
              item={heldItem}
              made={heldMade}
              unit={unit}
              files={files}
              onRetryAnalysis={onRetryAnalysis}
              sessionReady={sessionReady}
              viewerScope={viewerScope}
              uploads={uploads}
            />
          </div>
        )
      }
      tray={
        <UploadChips
          items={prepChips}
          selectedKey={heldShown?.key ?? null}
          onSelect={onSelectChip}
          onRemove={onRemoveChip}
          // 이미 넣은 파일은 견적을 다시 읽고, 더 고른 파일은 칩 이름을 바꾼다 (4차 QA 8번)
          onRenamed={(key, name) => {
            if (key.startsWith('item:')) onItemRenamed();
            else uploads.rename(key, name);
          }}
          disabled={disabled}
        />
      }
      footerClassName="min-h-14 content-center py-1.5"
    >
      <UploadNextStep
        notice={null}
        creating={creating}
        createError={null}
        busy={uploads.busy}
        doneCount={uploads.fileIds.length + itemCount}
        selectedCount={uploads.selectedCount}
        problemCount={uploads.problemCount}
        onNext={onNext}
        onRetryCreate={onNext}
        creatingText={uploadingText(uploads.busy)}
      />
    </ModelDropZone>
  );
}

/** 파일 칸 '제작 조건 고르기'를 누른 뒤 버튼 글 */
function uploadingText(busy: boolean) {
  return busy ? '파일을 올리는 중이에요' : '견적에 넣는 중이에요';
}

/** 다시 분석 버튼 상태. 고른 파일이 없으면 두지 않는다 */
function reanalyzeControl(
  selected: DraftQuoteItem | undefined,
  reanalysis: Reanalysis,
  locked: boolean,
): ComponentProps<typeof FileModelViewer>['reanalyze'] {
  if (!selected) return undefined;
  return {
    pending: reanalysis.pending.has(selected.file.fileId),
    error: reanalysis.errors[selected.file.fileId] ?? null,
    // AI가 읽는 동안 분석이 바뀌면 판이 바뀌어 결과가 버려진다 (docs/screens.md 5장 22번)
    disabled: locked,
    onReanalyze: () => reanalysis.reanalyze(selected.file.fileId),
  };
}

/** 파일 바꾸기 버튼 상태. 고른 파일이 없으면 두지 않는다 */
function replaceControl(
  selected: DraftQuoteItem | undefined,
  onReplace: (itemNo: number) => void,
  disabled: boolean,
): ComponentProps<typeof FileModelViewer>['replace'] {
  if (!selected) return undefined;
  return {
    onReplace: () => onReplace(selected.itemNo),
    disabled,
  };
}

type SelectedPreviewProps = {
  entries: ItemEntry[];
  selected: DraftQuoteItem | undefined;
  selectedMade: ModelVersion | null;
  unit: LengthUnit;
  files: AnalysesView;
  onRetryAnalysis: () => void;
  reanalysis: Reanalysis;
  locked: boolean;
  uploadsBusy: boolean;
  sessionReady: boolean;
  viewerScope: string;
  reviewItemNos: ReadonlySet<number> | undefined;
  onSelect: (itemNo: number) => void;
  onRemove: (item: DraftQuoteItem) => void;
  onRenamed: () => void;
  replaceInputRef: RefObject<HTMLInputElement | null>;
  onReplaceFile: (event: ChangeEvent<HTMLInputElement>) => void;
  onReplace: (itemNo: number) => void;
  onUnitChange: (unit: LengthUnit) => void;
  spec: SpecState;
};

/** 고른 파일의 미리보기 · 치수 · 표시 단위 · 사양서 첨부 */
function SelectedPreview({
  entries,
  selected,
  selectedMade,
  unit,
  files,
  onRetryAnalysis,
  reanalysis,
  locked,
  uploadsBusy,
  sessionReady,
  viewerScope,
  reviewItemNos,
  onSelect,
  onRemove,
  onRenamed,
  replaceInputRef,
  onReplaceFile,
  onReplace,
  onUnitChange,
  spec,
}: Readonly<SelectedPreviewProps>) {
  const file = fileStateOf(selected?.file.fileId, files);
  return (
    <section
      aria-labelledby="preview-title"
      className="flex min-w-0 flex-col overflow-hidden rounded-board border border-stage-border bg-stage max-md:-mx-4 max-md:rounded-none max-md:border-x-0 lg:min-h-0 lg:overflow-clip"
    >
      {/* 휴대폰은 '미리보기' 제목을 읽는 사람에게만 두고 모델 칩 줄이 화면 끝에서 끝까지 옆으로 밀린다 */}
      {/* 머리 줄은 견적 시작 화면과 같다: 높이 56px · '미리보기' 옆에 칩 줄 · 오른쪽 끝 '추가' (S15P31D110-370) */}
      <div className="flex min-h-14 shrink-0 items-center gap-3 border-b border-stage-border px-4 py-0.5 max-md:min-h-0 max-md:p-0">
        <h2
          id="preview-title"
          className="shrink-0 text-label font-semibold max-md:sr-only"
        >
          미리보기
        </h2>
        <div className="flex min-w-0 flex-1">
          <FileTabs
            items={entries}
            selectedNo={selected?.itemNo}
            onSelect={onSelect}
            onRemove={onRemove}
            // 이름을 바꾸면 견적을 다시 읽어 탭 · 아래 바 이름을 맞춘다 (4차 QA 8번)
            onRenamed={onRenamed}
            removeDisabled={locked}
            reviewItemNos={reviewItemNos}
          />
        </div>
        {/* 읽지 못한 파일을 바꿀 때 쓰는 칸. 하나만 고른다 */}
        <input
          ref={replaceInputRef}
          type="file"
          hidden
          onChange={onReplaceFile}
        />
      </div>

      {/* 다른 모델 · 제작 조건을 보는 동안 다 만들면 모델 칸 왼쪽 아래에 알린다(와이어프레임 v1.1).
          화면 읽기가 알림을 읽도록 알림 칸은 늘 그려 둔다 (docs/screens.md 5장 43번) */}
      <div className="relative flex flex-col lg:min-h-0 lg:flex-1">
        <ViewerMaterialContext.Provider
          value={selected?.options.materialCode ?? null}
        >
          {selectedMade ? (
            renderMadeStage(selectedMade, unit)
          ) : (
            <FileModelViewer
              file={selected?.file ?? null}
              analysis={file.analysis}
              inaccessible={file.inaccessible}
              analysisUnavailable={file.unavailable}
              onRetryAnalysis={onRetryAnalysis}
              reanalyze={reanalyzeControl(selected, reanalysis, locked)}
              enabled={sessionReady}
              scopeKey={viewerScope}
              // 휴대폰 첫 화면에 조건이 보이게 미리보기를 낮추고 단위를 뷰어에 겹쳐 쓴다
              compactPhone
              replace={replaceControl(
                selected,
                onReplace,
                locked || uploadsBusy,
              )}
            />
          )}
        </ViewerMaterialContext.Provider>
      </div>

      {!selectedMade && (
        <Measurements
          unit={unit}
          analysis={file.analysis}
          unavailable={file.unavailable}
        />
      )}

      {/* 선택한 파일의 단위는 왼쪽, 사양서 첨부는 오른쪽에 둔다.
      화면 어디에 끌어다 놓아도 올라가지만 안내 문구는 두지 않는다(끌면 "놓으면 파일이 추가돼요"가 뜬다).
      높이는 단위 칸(44px) + 위아래 6px로 오른쪽 입력창 위 선과 맞춘다(docs/ui-rules.md 2.16, S15P31D110-380) */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-t border-stage-border px-4 py-1.5 sm:gap-x-4">
        {selected ? (
          // 위 크기 · 부피 · 표면적을 보이는 단위를 바꾼다. 이미 넣은 파일 · 금액은 그대로다 (2026-11-13 QA 71번).
          // 표시 환산은 다음에 올릴 파일의 원본 단위를 바꾸지 않는다 (4차 QA 6번)
          <UnitField
            label="표시 단위"
            value={unit}
            onValueChange={onUnitChange}
            className="gap-3"
          />
        ) : null}
        {/* 붙인 사양서는 운영자가 확인한다(아래 바 '사양서 확인' 사유, 2026-11-14 2차 QA 37번) */}
        <SpecAttachment state={spec} disabled={locked} />
      </div>
    </section>
  );
}

/** 합계 미리보기가 다 계산한 때의 예상 완료일. 일부만 계산했으면 두지 않는다 */
function expectedDueDateOf(totalView: TotalEstimateView) {
  if (totalView?.kind === 'total' && !totalView.summary.partial)
    return totalView.summary.expectedDueDate;
  return null;
}

type ConditionsProps = {
  catalogError: boolean;
  onRetryCatalog: () => void;
  note: string | null;
  selected: DraftQuoteItem | undefined;
  catalog: Catalog | null;
  quote: DraftQuote;
  totalView: TotalEstimateView;
  updateItem: Draft['updateItem'];
  setDueDate: Draft['setDueDate'];
  priceable: boolean;
  estimateFailed: boolean;
  selectedPrice: MaterialPrice | undefined;
  priceCache: MaterialPriceCache;
  disabled: boolean;
};

/** 오른쪽 제작 조건 칸 */
function ConditionsBody(props: Readonly<ConditionsProps>) {
  return (
    // 열 최소 폭 0: 안의 긴 글(파일 이름 등)이 열을 넓혀 탭 칸이 옆으로 넘치지 않게 (docs/ui-rules.md 4.2)
    <div className="grid grid-cols-1 gap-5 pb-4 lg:gap-4">
      {props.catalogError && (
        <RetryAlert
          message="재질 · 후처리 목록을 불러오지 못했어요."
          actionLabel="다시 불러오기"
          onRetry={props.onRetryCatalog}
        />
      )}
      <ConditionsContent {...props} />
    </div>
  );
}

/** 조건 칸 본문: 안내 · 고른 파일의 조건 · 불러오는 중 */
function ConditionsContent({
  catalogError,
  note,
  selected,
  catalog,
  quote,
  totalView,
  updateItem,
  setDueDate,
  priceable,
  estimateFailed,
  selectedPrice,
  priceCache,
  disabled,
}: Readonly<ConditionsProps>) {
  if (note) return <p className="text-label text-muted-foreground">{note}</p>;
  if (selected && catalog) {
    // '이 파일 예상 금액 · 재질을 고르면 계산해요' 줄은 두지 않는다. 할 일은 아래 바 상태 줄이 알린다
    return (
      <ItemConditions
        key={selected.itemNo}
        quoteNo={quote.quoteNo}
        item={selected}
        materials={catalog.materials}
        finishes={catalog.finishes}
        dueDate={quote.requestedDueDate}
        expectedDueDate={expectedDueDateOf(totalView)}
        onChange={(patch) => {
          updateItem(selected.itemNo, patch);
        }}
        onDueDateChange={(date) => {
          setDueDate(date);
        }}
        // 합계 미리보기가 실패하면(한도 등) 재질 금액도 부르지 않아 합계가 한도를 쓰게 한다
        priceable={priceable && !estimateFailed}
        selectedPrice={selectedPrice}
        priceCache={priceCache}
        disabled={disabled}
      />
    );
  }
  if (catalogError) return null;
  return (
    <p className="text-label text-muted-foreground">
      {selected ? '조건을 불러오는 중이에요' : '파일을 추가해주세요'}
    </p>
  );
}

/** 아래 바 줄 배치 */
type FooterLayout = {
  /** 좁은 화면에서 금액 · 견적 받기를 한 줄에 둔다 */
  row: boolean;
  /** 넓은 화면에서 설명 · 요약 · 상태 줄을 쌓는다 */
  rows: boolean;
  /** 상태 줄을 요약 줄 아래로 내린다 */
  statusBelow: boolean;
};

function footerLayout(
  hasSelected: boolean,
  itemCount: number,
  detailOpen: boolean,
  status: Parameters<typeof finalizeStatusKind>,
): FooterLayout {
  return {
    // 아래 바 상태 줄이 글 한 줄이면 넓은 화면에서 요약 줄 아래로 내린다(요약 줄이 없으면 그대로)
    statusBelow: hasSelected && finalizeStatusKind(...status) === 'text',
    // 넓은 화면 아래 바: 왼쪽에 설명 · 요약 · 상태 줄을 쌓고(2~3줄), 오른쪽 금액 · 버튼은 그 줄 전체에 걸쳐 위아래 가운데에 둔다
    rows: hasSelected,
    // 좁은 화면 아래 바를 한 줄로 두는 때: 파일 하나 · 자세히 닫힘 · 말로 만드는 칩을 보지 않음
    row: itemCount === 1 && !detailOpen,
  };
}

/** 아래 바 각 칸의 줄 · 열 자리 */
function footerClassNames(
  { row, rows, statusBelow }: FooterLayout,
  itemCount: number,
) {
  const span = statusBelow
    ? 'lg:row-span-3 lg:row-start-1'
    : 'lg:row-span-2 lg:row-start-1';
  return {
    footer: cn(
      // 휴대폰은 금액 줄과 버튼 줄 사이를 좁혀 아래 바가 화면을 덜 가리게 한다
      'sticky bottom-0 z-10 mt-auto grid gap-3 py-3 max-lg:gap-1.5 max-lg:py-2.5 [border-image:linear-gradient(var(--color-border)_0_1px,var(--color-background)_0)_fill_0//0_100vmax] lg:grid-cols-[minmax(0,1fr)_auto_auto_auto] lg:items-center lg:gap-x-4 lg:gap-y-0.5',
      // 좁은 화면에서 파일이 하나면 금액(이름은 위에 쌓음)과 견적 받기를 한 줄에 둔다(아래 바 122 → 74px).
      // 첫 화면에 조건이 보이게 하려는 것이다. 자세히를 펼치거나 '다음 모델'이 있으면 전처럼 줄을 나눈다
      row && 'max-lg:grid-cols-[minmax(0,1fr)_auto] max-lg:items-center',
    ),
    status: cn(
      row && 'max-lg:col-span-full',
      statusBelow && 'lg:col-start-1 lg:row-start-3',
      // 운영자 확인 상자는 금액 왼쪽에 두고 아래 바 전체 높이 가운데에 맞춘다
      rows && !statusBelow && 'lg:col-start-2 lg:row-span-2 lg:row-start-1',
    ),
    total: cn(rows && span, 'lg:col-start-3'),
    actions: cn(
      'grid gap-2 lg:col-start-4 lg:flex',
      // 좁은 화면은 두 버튼을 같은 폭으로 나눈다 (docs/ui-rules.md 7.2)
      itemCount > 1 && 'grid-cols-2',
      row && 'max-lg:col-start-2',
      rows && span,
    ),
  };
}

type QuoteEditFooterProps = {
  selected: DraftQuoteItem | undefined;
  selectedIndex: number;
  itemCount: number;
  catalog: Catalog | null;
  requestedDueDate: DraftQuote['requestedDueDate'];
  summary: ReadinessSummary;
  review: EstimatePreviewState['preview'];
  estimate: EstimatePreviewState;
  totalView: TotalEstimateView;
  detailOpen: boolean;
  onDetailOpenChange: (open: boolean) => void;
  onNext: () => void;
  gate: FinalizeGate;
  finalizing: boolean;
  saving: boolean;
  finalizeError: Draft['finalizeError'];
  staging: boolean;
  specBusy: boolean;
};

/** 아래 바: 고른 파일 요약 · 준비 상태 · 예상 금액 합계 · 견적 받기 */
function QuoteEditFooter({
  selected,
  selectedIndex,
  itemCount,
  catalog,
  requestedDueDate,
  summary,
  review,
  estimate,
  totalView,
  detailOpen,
  onDetailOpenChange,
  onNext,
  gate,
  finalizing,
  saving,
  finalizeError,
  staging,
  specBusy,
}: Readonly<QuoteEditFooterProps>) {
  const layout = footerLayout(selected !== undefined, itemCount, detailOpen, [
    summary,
    review,
    estimate.checkFailed,
  ]);
  const classes = footerClassNames(layout, itemCount);
  return (
    /* 넓은 화면에서는 요약 줄을 금액 · 버튼과 같은 줄에 맞추고, 작은 설명만 그 위에 둔다.
       준비 상태 글은 요약 줄 아래에 두고 금액 · 버튼은 두 줄 가운데에 맞춘다. 운영자 확인 상자는 금액 왼쪽(2열)에 둔다.
       금액이 없을 때도 버튼은 오른쪽 끝(4열)에 둔다.
       내용은 본문 폭에 맞추고, 바탕 · 위 선만 화면 끝까지 칠한다(border-image 바깥 칠은 가로 스크롤을 만들지 않는다).
       */
    <footer className={classes.footer}>
      {/* 좁은 화면에서는 요약 줄을 읽는 사람에게만 남긴다(바로 위 조건 칸과 같은 내용) */}
      {selected && (
        <div className="min-w-0 max-lg:sr-only lg:contents">
          <p className="text-caption leading-4 text-muted-foreground lg:col-start-1">
            나의 제작 요청 · 모델 {selectedIndex + 1} / {itemCount}
          </p>
          {/* 위 작은 설명과 붙여 한 덩어리로 읽히게 줄 높이를 줄인다 */}
          <p className="flex min-w-0 items-baseline gap-1 text-label leading-5 font-semibold lg:col-start-1">
            <span className="min-w-0 truncate">
              {selected.file.name && (
                <>
                  <span className="font-mono">{selected.file.name}</span>
                  {' · '}
                </>
              )}
              {itemConditionsLine(selected, catalog, requestedDueDate)}
            </span>
            {/* 파일 금액은 두지 않는다. 아래 바 금액은 합계(부가세 포함) 하나로 두어 어느 쪽이 낼 돈인지 헷갈리지 않게 한다.
                파일 금액은 '자세히'에 있다 (docs/ui-rules.md 3.15) */}
          </p>
        </div>
      )}
      <FinalizeStatus
        summary={summary}
        review={review}
        checkFailed={estimate.checkFailed}
        className={classes.status}
      />
      <EstimateTotal
        view={totalView}
        onRetry={estimate.retry}
        requestedDueDate={requestedDueDate}
        open={detailOpen}
        onOpenChange={onDetailOpenChange}
        stackPhone={layout.row}
        showDue={false}
        className={classes.total}
      />
      <div className={classes.actions}>
        {/* 파일이 하나면 넘어갈 모델이 없어 두지 않는다 */}
        {itemCount > 1 && <Button onClick={onNext}>다음 모델</Button>}
        <Button
          variant="primary"
          onClick={gate.request}
          disabled={!summary.allReady || saving || staging || specBusy}
          loading={finalizing || gate.checking}
          loadingText={gate.checking ? '확인하는 중' : '견적 받는 중'}
        >
          견적 받기
          {/* 다음 화면으로 넘어가는 주 버튼만 화살표를 둔다 (docs/screens.md 5장 19번) */}
          <ArrowRight aria-hidden="true" />
        </Button>
      </div>
      {finalizeError && (
        <p
          role="alert"
          className="text-label text-danger max-lg:col-span-full lg:col-span-4 lg:mt-2"
        >
          <Sentences text={finalizeError} />
        </p>
      )}
    </footer>
  );
}

// 넓은 화면에서 보이는 칸 수(0 ~ 3)에 맞춘 열 수
const MEASUREMENT_COLUMNS = [
  '',
  'sm:grid-cols-1',
  'sm:grid-cols-2',
  'sm:grid-cols-3',
];

/**
 * 크기 · 부피 · 표면적. 받침 필요 면은 출력 방향 값이 응답에 들어오면 붙인다 (docs/screens.md 4장).
 * 휴대폰은 칸으로 나누지 않고 '이름 값'을 이어 써서 조건 칸이 덜 밀리게 한다 (docs/ui-rules.md 7.8)
 */
function Measurements({
  unit,
  analysis,
  unavailable,
}: Readonly<{
  /** 보이는 단위 (아래 '표시 단위') */
  unit: LengthUnit;
  analysis: FileAnalysis | undefined;
  /** 분석 상태 조회를 거듭 실패해 더 묻지 않는 파일 (use-file-analyses) */
  unavailable: boolean;
}>) {
  const m = describeMeasurements(analysis, unit);
  // 치수 줄은 늘 두어 값이 들어와도 위 3D 미리보기 높이가 바뀌지 않게 한다.
  // 분석 중이면 세 칸 모두 "재는 중"(docs/screens.md 4장, 표면적은 아직 값이 오지 않을 수 있음)
  const settled = unavailable || !isAnalyzing(analysis);
  const empty = settled ? '-' : '재는 중';
  const all = [
    { term: unit === 'INCH' ? '크기 (inch)' : '크기 (mm)', value: m.size },
    { term: '부피', value: m.volume },
    { term: '표면적', value: m.surfaceArea },
  ];
  // 다 잰 뒤 값이 없는 칸(표면적 등)은 뺀다. 줄은 그대로 남아 높이가 바뀌지 않고, 모두 없으면 세 칸에 '-'
  const measured = all.filter((row) => !settled || row.value !== null);
  const rows = measured.length > 0 ? measured : all;
  return (
    <dl
      className={cn(
        // 이름 · 값을 한 줄에 두어 칸을 낮게(약 36px) 둔다. 미리보기가 그만큼 크다
        'flex shrink-0 flex-wrap gap-x-4 gap-y-1 border-t border-stage-border px-4 py-2 sm:grid sm:gap-0 sm:p-0',
        MEASUREMENT_COLUMNS[rows.length],
      )}
    >
      {rows.map((row) => (
        <div
          key={row.term}
          className="flex min-w-0 items-baseline gap-1.5 border-stage-border sm:px-4 sm:py-2 sm:not-first:border-l"
        >
          <dt className="shrink-0 text-caption text-muted-foreground">
            {row.term}
          </dt>
          <dd className="truncate text-label font-semibold tabular-nums">
            {row.value ?? empty}
          </dd>
        </div>
      ))}
    </dl>
  );
}
