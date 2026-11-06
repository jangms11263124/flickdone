'use client';

import { useId, useEffect, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import { ChevronDown, ArrowRight } from 'lucide-react';
import { ChatComposer } from '@/components/chat/chat-composer';
import { ChatCard } from '@/components/chat/chat-message';
import { Money } from '@/components/ui/amount';
import { Button } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import { useSessionStore } from '@/features/auth/stores/session-store';
import { ModelDropZone } from '@/features/files/components/model-drop-zone';
import { UnitField } from '@/features/files/components/unit-field';
import { UploadList } from '@/features/files/components/upload-list';
import { useFileAnalyses } from '@/features/files/hooks/use-file-analyses';
import { useModelUploads } from '@/features/files/hooks/use-model-uploads';
import { useWindowFileDrop } from '@/features/files/hooks/use-window-file-drop';
import type { FileAnalysis } from '@/features/files/api/files-api';
import {
  setUploadUnit,
  useUploadUnit,
} from '@/features/files/stores/upload-unit-store';
import { describeMeasurements } from '@/features/files/utils/measurements';
import { FileModelViewer } from '@/features/model-viewer/components/file-model-viewer';
import { cn } from '@/lib/utils';
import {
  fetchFinishes,
  fetchMaterials,
  type Finish,
  type Material,
} from '../api/catalog-api';
import {
  MAX_QUOTE_ITEMS,
  type DraftQuoteItem,
  type ItemOptionsPatch,
} from '../api/quotes-api';
import { useConditionsChat } from '../hooks/use-conditions-chat';
import {
  NO_PRICE,
  PRICE_LOADING,
  type MaterialPrice,
  type MaterialPriceCache,
} from '../hooks/use-material-prices';
import { useDraftQuote } from '../hooks/use-draft-quote';
import { useEstimatePreview } from '../hooks/use-estimate-preview';
import { useFinalizeGate } from '../hooks/use-finalize-gate';
import { useQuoteInterpret } from '../hooks/use-quote-interpret';
import { useSpecAttachment } from '../hooks/use-spec-attachment';
import { itemConditionsLine, recommendedFields } from '../utils/chat-reply';
import {
  DUE_KEY,
  MAX_INTERPRET_TEXT,
  editedKeys,
  isStillApplied,
} from '../utils/interpret';
import { copyableOptions, sameOptions } from '../utils/item-options';
import { itemEstimateView, totalEstimateView } from '../utils/live-estimate';
import {
  hasAnalyzingFile,
  isAnalyzing,
  itemReadiness,
  readinessSummary,
} from '../utils/item-readiness';
import { decodeQuoteNo } from '../utils/quote-route';
import { addExample } from '../utils/start-request';
import {
  ASSISTANT_COMPOSER,
  AssistantPanel,
  CONDITION_PLACEHOLDER,
  type AssistantTab,
} from './assistant-panel';
import { ConditionsChat } from './conditions-chat';
import { FileTabs } from './file-tabs';
import { FinalizeConfirm } from './finalize-confirm';
import { FinalizeStatus, finalizeStatusKind } from './finalize-status';
import { ItemConditions } from './item-conditions';
import { EstimateTotal, ItemEstimate } from './live-estimate';
import { QuoteLoadError } from './quote-load-error';
import { RemoveItemConfirm } from './remove-item-confirm';
import { RetryAlert } from './retry-alert';
import { SpecAttachment } from './spec-attachment';

/** 제작 조건 탭에서 쓸 때 입력창 안 글 (와이어프레임 v1.1 QuoteNewConditions) */
const CONDITIONS_TAB_PLACEHOLDER =
  '조건도 말로 바꿀 수 있어요. 예: 10개로 바꿔줘';

/**
 * 02 모델 준비 · 제작 조건 (F1-06, F2-01, F1-04는 P1, 와이어프레임 v1.1 QuoteNew · QuoteNewConditions).
 * 왼쪽은 모델 미리보기, 오른쪽은 'AI 대화 / 제작 조건' 탭과 탭 아래 입력창 하나.
 * 입력창에 쓴 글은 AI가 읽어 조건을 바로 채우고(되돌릴 수 있음), 애매한 것은 대화에서 되묻는다(F1-03 · F1-05, docs/screens.md 5장 46 · 47번).
 * 첫 화면에서 쓴 글은 파일 분석이 끝나면 한 번 읽는다(5장 37번). 파일마다 조건을 고르면 바로 저장하고,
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
    <QuoteEditSession
      key={JSON.stringify([quoteNo, viewerScope])}
      quoteNo={quoteNo}
      viewerScope={viewerScope}
      sessionReady={sessionReady}
    />
  );
}

function QuoteEditSession({
  quoteNo,
  viewerScope,
  sessionReady,
}: {
  quoteNo: string;
  viewerScope: string;
  sessionReady: boolean;
}) {
  const draft = useDraftQuote(quoteNo);
  // 사양서 첨부 (F1-04, docs/screens.md 5장 63번)
  const spec = useSpecAttachment({
    spec: draft.quote?.specFile ?? null,
    setSpecFile: draft.setSpecFile,
    markSpecInterpreted: draft.markSpecInterpreted,
  });
  // 새로고침해도 interpret를 다시 부르지 않고 불러온 견적의 interpretation으로 회차 · 되물음을 되살린다
  const ai = useQuoteInterpret(quoteNo, {
    quote: draft.quote,
    reload: draft.reload,
    onResult: (result) => {
      draft.setNeedsReview(result.needsReview);
      // 붙어 있던 사양서는 이 해석과 함께 AI에게 갔다 (해석 중에는 첨부를 잠근다)
      spec.markRead(result);
    },
  });
  const [catalog, setCatalog] = useState<{
    materials: Material[];
    finishes: Finish[];
  } | null>(null);
  const [catalogError, setCatalogError] = useState(false);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [selectedNo, setSelectedNo] = useState<number>();
  // 휴대폰에서 제작 조건 탭 맨 위 원문을 펼쳤다 (docs/screens.md 5장 59번)
  const [sourceOpen, setSourceOpen] = useState(false);
  const sourceId = useId();
  // 휴대폰 재질 줄에서 받은 금액. 품목을 바꿔 조건 칸이 다시 그려져도 같은 조건은 다시 부르지 않는다 (docs/screens.md 5장 60번)
  const [materialPrices] = useState<MaterialPriceCache>(() => new Map());
  // 첫 화면에서 고른 단위를 이어 쓴다 (docs/screens.md 5장 36번)
  const unit = useUploadUnit();
  // 아래 바 금액 자세히 (좁은 화면에서는 아래 바를 펼친다)
  const [detailOpen, setDetailOpen] = useState(false);
  // 고객이 고른 탭. 고르기 전에는 나눌 대화가 있으면 AI 대화, 없으면 제작 조건
  const [chosenTab, setChosenTab] = useState<AssistantTab | null>(null);
  const [message, setMessage] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  // 빼기 확인 창에 띄운 품목 · 빼는 중 · 창 안 실패 문구
  const [removing, setRemoving] = useState<DraftQuoteItem | null>(null);
  const [removePending, setRemovePending] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  // 뺀 뒤 확인 창이 닫히면 포커스를 옮길 탭 (뺀 탭은 없어져 ✕로 돌아갈 수 없다). 'empty'면 '파일 선택'
  const focusAfterRemove = useRef<number | 'empty' | null>(null);
  const removeInFlight = useRef(false);
  const previewRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      fetchMaterials(controller.signal),
      fetchFinishes(controller.signal),
    ])
      .then(([materials, finishes]) => setCatalog({ materials, finishes }))
      .catch(() => {
        if (!controller.signal.aborted) setCatalogError(true);
      });
    return () => controller.abort();
  }, [catalogAttempt]);

  const items = draft.quote?.items ?? [];
  const selected = items.find((i) => i.itemNo === selectedNo) ?? items[0];
  const {
    analyses,
    unavailable,
    inaccessible,
    retry: retryAnalyses,
  } = useFileAnalyses(
    items.map((i) => i.file.fileId),
    viewerScope,
    sessionReady,
  );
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

  // 올린 파일은 서버 확인이 끝나면 품목으로 넣고, 넣었으면 업로드 목록에서 뺀다.
  // 넣지 못하면 그 파일을 실패로 두어 다시 시도(처음부터 올리기)할 수 있게 한다
  const uploads = useModelUploads({
    maxFiles: MAX_QUOTE_ITEMS - items.length,
    limitMessage: `견적 하나에 파일은 ${MAX_QUOTE_ITEMS}개까지 넣을 수 있어요.`,
    onUploaded: (fileId, key) => {
      void draft.addFile(fileId).then((added) => {
        if (added) uploads.remove([key]);
        else uploads.fail(key, '견적에 넣지 못했어요. 다시 시도해주세요.');
      });
    },
  });
  // 준비된 파일이 있으면 화면 조건으로 가격을 미리 계산해 예상 금액을 보인다. 분석 중 · 재질 · 수량이 빈 파일은 빼고 계산한다.
  // 저장 · 올리기를 기다리지 않는다(견적 받기는 저장 · 올리기가 끝나야 눌린다).
  // 다만 재질 · 수량이 빈 파일이 있으면 서버가 저장된 값으로 계산해서, 저장 중에는 끝난 뒤 부른다
  const estimate = useEstimatePreview(
    draft.quote,
    entries.map((e) => e.readiness),
    summary.estimable,
    draft.saving,
    // 사양서를 붙이거나 AI가 읽으면(다른 탭에서 읽은 것을 다시 읽어 알아도) 서버의 검토 판정이 바뀐다 (사양서를 읽지 않으면 운영자 확인)
    spec.spec
      ? `${spec.spec.fileId}:${spec.spec.interpreted}:${ai.result?.round ?? ''}`
      : '',
  );
  // 운영자 확인 미리 안내는 모든 파일이 준비된 뒤에만 보인다. 분석 중인 파일은 검토 사유로 세지 않아 끝나면 바뀔 수 있다(docs/api.md 5장 estimate)
  const review = summary.allReady ? estimate.preview : null;
  // 검토 대상이면 견적 받기 전에 한 번 더 묻는다. 판정을 기다리는 동안에는 조건을 고치지 못하게 잠근다
  const gate = useFinalizeGate(estimate, draft.finalize);
  // AI가 글을 읽는 동안에도 조건 · 파일을 잠근다. 그사이 견적이 바뀌면 서버가 결과를 버리고(stale) 회차만 쓰며,
  // 마지막 회차면 운영자 확인으로 고정된다 (docs/screens.md 5장 22번)
  const locked = draft.finalizing || gate.checking || ai.interpreting;
  // 해석 중에 판이 바뀌지 않게, 판을 바꾸는 일(저장 · 파일 올리기 · 파일 분석)이 끝난 뒤에 보낸다.
  // 분석이 끝나면 서버가 품목에 크기(bboxMm)를 넣어 판이 바뀐다 (docs/screens.md 5장 22번). 그동안 보낸 글은 들고 있다가 보낸다
  const analyzing = hasAnalyzingFile(
    items.map((item) => item.file.fileId),
    analyses,
    unavailable,
  );
  let waitText: string | undefined;
  if (uploads.busy) waitText = '파일을 다 올리면 이 글로 조건을 채워드려요';
  else if (spec.busy) waitText = '사양서를 다 붙이면 이 글로 조건을 채워드려요';
  else if (analyzing) waitText = '파일 분석이 끝나면 이 글로 조건을 채워드려요';
  const chat = useConditionsChat({
    ai,
    quote: draft.quote,
    catalog,
    ready:
      items.length > 0 &&
      waitText === undefined &&
      !draft.saving &&
      (catalog !== null || catalogError) &&
      !draft.finalizing &&
      !gate.checking,
    saving: draft.saving,
    reviewShown: review !== null,
    onUpdateItem: (itemNo, patch) => void draft.updateItem(itemNo, patch),
    onDueDateChange: (date) => void draft.setDueDate(date),
  });
  const addFiles = (files: File[]) => uploads.add(files, unit);
  // 파일이 없으면 파일 올리기 칸(ModelDropZone)이 화면 끌어다 놓기를 맡는다 (두 번 올리지 않게).
  // 견적을 불러오는 동안은 그 칸이 없어 이 화면이 받는다
  const empty = draft.quote !== null && items.length === 0;
  const { dragging } = useWindowFileDrop(addFiles, !locked && !empty);

  if (draft.loadError) {
    return (
      <QuoteLoadError
        {...draft.loadError}
        onRetry={() => void draft.reload()}
      />
    );
  }
  if (!draft.quote) {
    return (
      <p role="status" className="py-12 text-body text-muted-foreground">
        견적을 불러오는 중이에요
      </p>
    );
  }

  const quote = draft.quote;
  const selectedIndex = selected ? items.indexOf(selected) : -1;
  const selectedEntry = entries[selectedIndex];
  const selectedEstimate =
    selected && selectedEntry
      ? itemEstimateView(estimate, selected, selectedEntry.readiness)
      : null;
  const totalView = totalEstimateView(estimate);
  // 휴대폰 고른 재질 줄 금액은 합계 미리보기의 이 파일 금액을 쓴다 (따로 부르지 않는다)
  let selectedPrice: MaterialPrice = estimate.pending
    ? PRICE_LOADING
    : NO_PRICE;
  if (selectedEstimate?.kind === 'price') {
    selectedPrice = selectedEstimate.updating
      ? PRICE_LOADING
      : { kind: 'price', amount: selectedEstimate.price.lineTotal };
  }
  // 아래 바 상태 줄이 글 한 줄이면 넓은 화면에서 요약 줄 아래로 내린다(요약 줄이 없으면 그대로)
  const statusBelow =
    selected !== undefined &&
    finalizeStatusKind(summary, review, estimate.checkFailed) === 'text';
  // 합계가 없어지면(실패 · 분석 중) 자세히도 닫는다. 다시 합계가 와도 저절로 펼쳐지지 않게
  if (detailOpen && totalView?.kind !== 'total') setDetailOpen(false);
  const tab: AssistantTab =
    chosenTab ??
    (quote.requestText?.trim() || quote.interpretation ? 'chat' : 'conditions');
  // AI가 이 화면에서 채운 값 (새로고침 뒤에는 무엇을 채웠는지 남지 않는다)
  const filled = ai.restored ? null : ai.applied;
  const filledShown = filled !== null && isStillApplied(filled, quote);
  // 원문: 이 화면에서 마지막으로 보낸 글, 없으면 첫 화면에서 쓴 글
  const sourceText = chat.lastText ?? (quote.requestText?.trim() || null);
  const unanswered = chat.asks.filter((ask) => ask.answer === null).length;
  // 회차 한도면 서버가 AI를 부르지 않아 더 보내도 소용없어 입력창을 막는다.
  // 한 번 남으면 글을 쓰는 자리(입력창 아래)에서 미리 알린다 (docs/screens.md 5장 49번)
  let composerHint: string | undefined;
  if (ai.limitReached) {
    composerHint =
      tab === 'conditions'
        ? '조건은 위 칸에서 골라주세요'
        : '조건은 ‘제작 조건’ 탭에서 골라주세요';
  } else if (ai.roundsLeft === 1)
    composerHint = '한 번 더 보낼 수 있어요. 남은 조건을 모두 적어주세요';
  const goNext = () => {
    const next = items[(selectedIndex + 1) % items.length];
    if (next) setSelectedNo(next.itemNo);
  };
  // 고객이 고친 칸: 저장하고, AI 제안이 이 칸을 덮지 않게 알린다
  const editItem = (item: DraftQuoteItem, patch: ItemOptionsPatch) => {
    ai.markEdited(editedKeys(item, patch));
    void draft.updateItem(item.itemNo, patch);
  };
  const editDueDate = (date: string | null) => {
    ai.markEdited([DUE_KEY]);
    void draft.setDueDate(date);
  };
  const applyToAll = () => {
    if (!selected) return;
    const patch = copyableOptions(selected.options);
    for (const item of items) {
      if (item.itemNo !== selected.itemNo) editItem(item, patch);
    }
  };
  // 글은 어느 탭에서 보내도 AI 대화 탭에서 답을 본다
  const send = (text: string) => {
    chat.send(text);
    setMessage('');
    setChosenTab('chat');
  };
  // 예시는 보내지 않고 입력창에 더한다(쓰던 글은 지우지 않음). 고객이 고쳐서 보낼 수 있게 입력 칸으로 옮긴다
  const pickExample = (text: string) => {
    setMessage((prev) => addExample(prev, text));
    composerRef.current?.focus();
  };
  // 파일 빼기: 고른 탭이 빠지면 오른쪽 이웃(없으면 왼쪽)을 고르고, AI가 채운 값 되돌리기에서 그 파일을 뺀다
  const openRemove = (item: DraftQuoteItem) => {
    setRemoveError(null);
    setRemoving(item);
  };
  const confirmRemove = async () => {
    // 다시 그리기 전에 두 번 눌려도 한 번만 보낸다
    if (!removing || removeInFlight.current) return;
    removeInFlight.current = true;
    const { itemNo } = removing;
    const index = items.findIndex((i) => i.itemNo === itemNo);
    const neighbor = items[index + 1] ?? items[index - 1];
    setRemovePending(true);
    setRemoveError(null);
    const result = await draft.removeItem(itemNo);
    removeInFlight.current = false;
    setRemovePending(false);
    if (result.status === 'failed') {
      setRemoveError(result.message);
      return;
    }
    // 이미 빠져 있었던 것(404)도 뺀 것과 같이 이웃을 고른다. 견적을 받은 요청(409)은 견적서로 간다
    if (result.status !== 'reloaded') {
      if (selected?.itemNo === itemNo) setSelectedNo(neighbor?.itemNo);
      focusAfterRemove.current = neighbor?.itemNo ?? 'empty';
      const applied = ai.applied;
      if (applied?.items.some((change) => change.itemNo === itemNo)) {
        const rest = applied.items.filter((change) => change.itemNo !== itemNo);
        ai.markApplied(
          rest.length > 0 || applied.dueDate
            ? { ...applied, items: rest }
            : null,
        );
      }
    }
    setRemoving(null);
  };
  const focusAfterClose = (event: Event) => {
    const target = focusAfterRemove.current;
    focusAfterRemove.current = null;
    if (target === null) return;
    const element =
      target === 'empty'
        ? previewRef.current?.querySelector<HTMLElement>('button')
        : previewRef.current?.querySelector<HTMLElement>(
            `[data-item-no="${target}"]`,
          );
    if (!element) return;
    event.preventDefault();
    element.focus();
  };
  // 되물음 선택지 금액은 분석이 끝난 파일만 계산한다
  const priceable = (itemNo: number) => {
    const item = items.find((i) => i.itemNo === itemNo);
    const analysis = item && analyses[item.file.fileId];
    return (
      analysis !== undefined &&
      analysis.status === 'SUCCEEDED' &&
      analysis.computable !== false
    );
  };

  return (
    <div className="grid gap-6 pt-6 md:pt-8">
      {/* 화면 이름은 위 단계 표시(02 제작 조건)가 보여 준다 (와이어프레임 02) */}
      <h1 className="sr-only">제작 조건</h1>

      {/* 넓은 화면은 오른쪽 칸 안에서 조건을 내려 보며, 왼쪽은 파일·치수·첨부 줄을 두고 뷰어가 남은 높이를 채운다.
          휴대폰은 위에서부터 모델 칩 → 미리보기 → 치수 → 단위 → 탭으로 쌓고, 두 칸 모두 틀 없이 화면 끝까지 채운다
          (와이어프레임 v1.1 QuoteNewMobile, docs/ui-rules.md 7.3, docs/screens.md 5장 58번) */}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,28.75rem)]">
        {/* 파일이 없으면(마지막 파일을 뺐거나 파일 없이 만든 견적) 첫 화면과 같은 파일 올리기 칸을 둔다 (docs/screens.md 5장 56번) */}
        <div ref={previewRef} className="contents">
          {empty ? (
            <ModelDropZone
              unit={unit}
              onUnitChange={setUploadUnit}
              onFiles={addFiles}
              disabled={locked}
            >
              {uploads.items.length > 0 && (
                <UploadList
                  items={uploads.items}
                  onRetry={uploads.retry}
                  onRemove={(key) => uploads.remove([key])}
                  disabled={locked}
                />
              )}
            </ModelDropZone>
          ) : (
            <section
              aria-labelledby="preview-title"
              className="flex min-w-0 flex-col overflow-hidden rounded-board border border-border bg-stage max-md:-mx-4 max-md:rounded-none max-md:border-x-0 lg:overflow-clip"
            >
              {/* 휴대폰은 '미리보기' 제목을 읽는 사람에게만 두고 모델 칩 줄이 화면 끝에서 끝까지 옆으로 밀린다 */}
              <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border px-4 py-3 max-md:px-0 max-md:py-1">
                <h2
                  id="preview-title"
                  className="text-label font-semibold text-muted-foreground max-md:sr-only"
                >
                  미리보기
                </h2>
                <div className="ml-auto min-w-0 max-w-full max-md:w-full">
                  <FileTabs
                    items={entries}
                    selectedNo={selected?.itemNo}
                    onSelect={setSelectedNo}
                    onAdd={() => fileInput.current?.click()}
                    onRemove={openRemove}
                    removeDisabled={locked}
                    addDisabled={locked || items.length >= MAX_QUOTE_ITEMS}
                    reviewItemNos={review?.itemNos}
                  />
                </div>
                <input
                  ref={fileInput}
                  type="file"
                  multiple
                  hidden
                  onChange={(event) => {
                    const files = Array.from(event.currentTarget.files ?? []);
                    if (files.length > 0) addFiles(files);
                    event.currentTarget.value = '';
                  }}
                />
              </div>

              <FileModelViewer
                file={selected?.file ?? null}
                analysis={selected && analyses[selected.file.fileId]}
                inaccessible={
                  !!selected && inaccessible.has(selected.file.fileId)
                }
                analysisUnavailable={
                  !!selected && unavailable.has(selected.file.fileId)
                }
                onRetryAnalysis={retryAnalyses}
                enabled={sessionReady}
                scopeKey={viewerScope}
              />

              <Measurements
                analysis={selected && analyses[selected.file.fileId]}
                unavailable={
                  !!selected && unavailable.has(selected.file.fileId)
                }
              />

              {/* 파일을 더 올릴 때 쓰는 단위는 왼쪽, 사양서 첨부는 오른쪽에 둔다.
              화면 어디에 끌어다 놓아도 올라가지만 안내 문구는 두지 않는다(끌면 "놓으면 파일이 추가돼요"가 뜬다) */}
              <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-border px-4 py-2">
                <UnitField
                  label="추가할 파일 단위"
                  value={unit}
                  onValueChange={setUploadUnit}
                  disabled={locked}
                  className="gap-3"
                />
                {/* 붙이면 AI 대화 탭에서 사양서를 읽히는 법을 보인다 (docs/screens.md 5장 63 · 64번).
                    AI가 읽는 동안 바꾸면 판이 바뀌어 결과가 버려져 잠근다 */}
                <SpecAttachment
                  state={spec}
                  onAttached={() => setChosenTab('chat')}
                  disabled={locked}
                />
              </div>

              {uploads.items.length > 0 && (
                <div className="shrink-0 border-t border-border p-4">
                  <UploadList
                    items={uploads.items}
                    onRetry={uploads.retry}
                    onRemove={(key) => uploads.remove([key])}
                    disabled={locked}
                  />
                </div>
              )}
            </section>
          )}
        </div>

        <AssistantPanel
          // 휴대폰은 틀 없이 화면 끝까지 채우고 내용 높이대로 둔다 (docs/ui-rules.md 7.3). 첫 화면(QuoteStart)은 그대로
          className="max-md:-mx-4 max-md:min-h-0 max-md:rounded-none max-md:border-0 max-md:bg-background lg:h-[clamp(34rem,calc(100dvh-17rem),52rem)]"
          tab={tab}
          onTabChange={setChosenTab}
          // 답할 물음이 남으면 탭 이름 옆에 노란 점. 노랑은 고객이 할 일 색이다 (docs/ui-rules.md 5.6)
          conditionsBadge={
            unanswered > 0 && (
              <>
                <span
                  aria-hidden="true"
                  className="size-2 shrink-0 rounded-full bg-warning"
                />
                <span className="sr-only">답할 물음이 있어요</span>
              </>
            )
          }
          chat={
            <ConditionsChat
              chat={chat}
              ai={ai}
              quote={quote}
              catalog={catalog}
              priceable={priceable}
              waitText={waitText}
              spec={spec.unread ? spec.spec : null}
              onUpdateItem={(itemNo, patch) =>
                void draft.updateItem(itemNo, patch)
              }
              onDueDateChange={(date) => void draft.setDueDate(date)}
              onSelectItem={(itemNo) => setSelectedNo(itemNo)}
              onPickExample={pickExample}
              disabled={locked}
            />
          }
          conditions={
            // 열 최소 폭 0: 안의 긴 글(파일 이름 등)이 열을 넓혀 탭 칸이 옆으로 넘치지 않게 (docs/ui-rules.md 4.2)
            <div className="grid grid-cols-1 gap-6 pb-4">
              {ai.interpreting && (
                // 읽는 동안 조건 · 파일은 잠근다 (그사이 견적이 바뀌면 결과가 버려지고 회차만 쓰인다)
                <p role="status" className="text-label text-muted-foreground">
                  <Sentences text="AI가 요청 글을 읽고 있어요. 다 읽으면 조건을 고칠 수 있어요." />
                </p>
              )}
              {sourceText && (
                // 휴대폰은 제목 줄만 두고 '원문 보기'로 펼친다. 넓은 화면은 늘 세 줄까지 보인다
                <ChatCard
                  title={
                    filledShown ? 'AI가 내 글을 보고 채웠어요' : '내가 쓴 글'
                  }
                  aside={
                    <Button
                      variant="quiet"
                      size="sm"
                      aria-expanded={sourceOpen}
                      aria-controls={sourceId}
                      onClick={() => setSourceOpen((open) => !open)}
                      className="md:hidden"
                    >
                      {sourceOpen ? '원문 접기' : '원문 보기'}
                      <ChevronDown
                        aria-hidden="true"
                        className={cn(sourceOpen && 'rotate-180')}
                      />
                    </Button>
                  }
                >
                  <p
                    id={sourceId}
                    className={cn(
                      'line-clamp-3 whitespace-pre-wrap text-muted-foreground',
                      sourceOpen ? 'max-md:line-clamp-none' : 'max-md:hidden',
                    )}
                  >
                    {sourceText}
                  </p>
                </ChatCard>
              )}
              {catalogError && (
                <RetryAlert
                  message="재질 · 후처리 목록을 불러오지 못했어요."
                  actionLabel="다시 불러오기"
                  onRetry={() => {
                    setCatalogError(false);
                    setCatalogAttempt((attempt) => attempt + 1);
                  }}
                />
              )}
              {selected && catalog ? (
                <>
                  <ItemConditions
                    key={selected.itemNo}
                    quoteNo={quote.quoteNo}
                    item={selected}
                    materials={catalog.materials}
                    finishes={catalog.finishes}
                    dueDate={quote.requestedDueDate}
                    onChange={(patch) => editItem(selected, patch)}
                    onDueDateChange={editDueDate}
                    onApplyToAll={items.length > 1 ? applyToAll : undefined}
                    appliedToAll={items.every((item) =>
                      sameOptions(item.options, selected.options),
                    )}
                    recommended={recommendedFields(
                      filled,
                      quote,
                      selected.itemNo,
                    )}
                    // 합계 미리보기가 실패하면(한도 등) 재질 금액도 부르지 않아 합계가 한도를 쓰게 한다
                    priceable={priceable(selected.itemNo) && !estimate.failed}
                    selectedPrice={selectedPrice}
                    priceCache={materialPrices}
                    disabled={locked}
                  />
                  {selectedEstimate && <ItemEstimate view={selectedEstimate} />}
                </>
              ) : (
                !catalogError && (
                  <p className="text-label text-muted-foreground">
                    {selected
                      ? '조건을 불러오는 중이에요'
                      : '파일을 추가해주세요'}
                  </p>
                )
              )}
            </div>
          }
          // 저장 실패는 AI가 채운 값에서도 생겨 어느 탭에서든 보이게 입력창 위에 둔다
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
          composer={
            <ChatComposer
              {...ASSISTANT_COMPOSER}
              // 말로 만들기는 아직 이 화면에 잇지 않아 모양을 만들어 준다고 하지 않는다 (docs/screens.md 5장 46번)
              placeholder={
                tab === 'conditions'
                  ? CONDITIONS_TAB_PLACEHOLDER
                  : CONDITION_PLACEHOLDER
              }
              value={message}
              onValueChange={setMessage}
              onSend={send}
              inputRef={composerRef}
              hint={composerHint}
              disabled={draft.finalizing || gate.checking || ai.limitReached}
              sending={ai.interpreting}
              maxLength={MAX_INTERPRET_TEXT}
            />
          }
        />
      </div>

      {/* 넓은 화면에서는 요약 줄을 금액 · 버튼과 같은 줄에 맞추고, 작은 설명만 그 위에 둔다.
          준비 상태 글은 요약 줄 아래에 두고 금액 · 버튼은 두 줄 가운데에 맞춘다. 운영자 확인 상자는 금액 왼쪽(2열)에 둔다.
          금액이 없을 때도 버튼은 오른쪽 끝(4열)에 둔다.
          내용은 본문 폭에 맞추고, 바탕 · 위 선만 화면 끝까지 칠한다(border-image 바깥 칠은 가로 스크롤을 만들지 않는다) */}
      <footer className="sticky bottom-0 z-10 grid gap-3 py-3 [border-image:linear-gradient(var(--color-border)_0_1px,var(--color-background)_0)_fill_0//0_100vmax] lg:grid-cols-[minmax(0,1fr)_auto_auto_auto] lg:items-center lg:gap-x-4 lg:gap-y-0.5">
        {/* 좁은 화면에서는 요약 줄을 읽는 사람에게만 남긴다(바로 위 조건 칸과 같은 내용) */}
        {selected && (
          <div className="min-w-0 max-lg:sr-only lg:contents">
            <p className="text-caption text-muted-foreground lg:col-span-4">
              나의 제작 요청 · 모델 {selectedIndex + 1} / {items.length}
            </p>
            <p className="flex min-w-0 items-baseline gap-1 text-body font-medium">
              <span className="min-w-0 truncate">
                {selected.file.name && (
                  <>
                    <span className="font-mono">{selected.file.name}</span>
                    {' · '}
                  </>
                )}
                {itemConditionsLine(selected, catalog, quote.requestedDueDate)}
              </span>
              {selectedEstimate?.kind === 'price' && (
                <span
                  className={cn(
                    'shrink-0 text-muted-foreground',
                    selectedEstimate.updating && 'opacity-60',
                  )}
                >
                  ·{' '}
                  <Money
                    amount={selectedEstimate.price.lineTotal}
                    className="font-semibold text-foreground"
                  />
                </span>
              )}
            </p>
          </div>
        )}
        <FinalizeStatus
          summary={summary}
          review={review}
          checkFailed={estimate.checkFailed}
          specNote={
            spec.unread && !ai.limitReached
              ? 'AI 대화로 사양서를 먼저 보내주세요.'
              : undefined
          }
          compact={!detailOpen}
          className={cn(statusBelow && 'lg:col-start-1 lg:row-start-3')}
        />
        <EstimateTotal
          view={totalView}
          onRetry={estimate.retry}
          requestedDueDate={quote.requestedDueDate}
          open={detailOpen}
          onOpenChange={setDetailOpen}
          className={cn(
            statusBelow && 'lg:col-start-3 lg:row-span-2 lg:row-start-2',
          )}
        />
        <div
          className={cn(
            'grid gap-2 lg:col-start-4 lg:flex',
            // 좁은 화면은 두 버튼을 같은 폭으로 나눈다 (docs/ui-rules.md 7.2)
            items.length > 1 && 'grid-cols-2',
            statusBelow && 'lg:row-span-2 lg:row-start-2',
          )}
        >
          {/* 파일이 하나면 넘어갈 모델이 없어 두지 않는다 */}
          {items.length > 1 && <Button onClick={goNext}>다음 모델</Button>}
          <Button
            variant="primary"
            onClick={gate.request}
            disabled={
              !summary.allReady ||
              draft.saving ||
              uploads.busy ||
              spec.busy ||
              ai.interpreting ||
              chat.pending !== null
            }
            loading={draft.finalizing || gate.checking}
            loadingText={gate.checking ? '확인하는 중' : '견적 받는 중'}
          >
            견적 받기
            {/* 다음 화면으로 넘어가는 주 버튼만 화살표를 둔다 (docs/screens.md 5장 19번) */}
            <ArrowRight aria-hidden="true" />
          </Button>
        </div>
        {draft.finalizeError && (
          <p
            role="alert"
            className="text-label text-danger lg:col-span-4 lg:mt-2"
          >
            <Sentences text={draft.finalizeError} />
          </p>
        )}
      </footer>

      {dragging && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-4 z-20 grid place-items-center rounded-board border-2 border-dashed border-primary bg-background/80"
        >
          <p className="text-title font-semibold">놓으면 파일이 추가돼요</p>
        </div>
      )}

      <RemoveItemConfirm
        item={removing}
        pending={removePending}
        error={removeError}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        onConfirm={() => void confirmRemove()}
        onCloseAutoFocus={focusAfterClose}
      />

      <FinalizeConfirm
        open={gate.confirmOpen}
        onOpenChange={gate.setConfirmOpen}
        onConfirm={gate.confirm}
      />
    </div>
  );
}

// 보이는 칸 수(0 ~ 3)에 맞춘 열 수
const MEASUREMENT_COLUMNS = [
  '',
  'grid-cols-1',
  'grid-cols-2',
  'grid-cols-2 sm:grid-cols-3',
];

/** 크기 · 부피 · 표면적. 받침 필요 면은 출력 방향 값이 응답에 들어오면 붙인다 (docs/screens.md 4장) */
function Measurements({
  analysis,
  unavailable,
}: Readonly<{
  analysis: FileAnalysis | undefined;
  /** 분석 상태 조회를 거듭 실패해 더 묻지 않는 파일 (use-file-analyses) */
  unavailable: boolean;
}>) {
  const m = describeMeasurements(analysis);
  // 분석 중이면 모든 칸에 "재는 중". 끝났거나 더 묻지 않으면 값이 없는 칸은 숨긴다(docs/screens.md 4장, 표면적은 아직 값이 오지 않음)
  const settled = unavailable || !isAnalyzing(analysis);
  const rows = [
    { term: '크기 (mm)', value: m.size },
    { term: '부피', value: m.volume },
    { term: '표면적', value: m.surfaceArea },
  ].filter((row) => !settled || row.value !== null);
  if (rows.length === 0) return null;
  return (
    <dl
      className={cn(
        'grid shrink-0 border-t border-border',
        MEASUREMENT_COLUMNS[rows.length],
      )}
    >
      {rows.map((row) => (
        <div
          key={row.term}
          className="grid gap-0.5 border-border px-4 py-2.5 not-first:border-l max-sm:nth-3:col-span-2 max-sm:nth-3:border-t max-sm:nth-3:border-l-0"
        >
          <dt className="text-caption text-muted-foreground">{row.term}</dt>
          <dd className="text-label font-semibold tabular-nums">
            {row.value ?? '재는 중'}
          </dd>
        </div>
      ))}
    </dl>
  );
}
