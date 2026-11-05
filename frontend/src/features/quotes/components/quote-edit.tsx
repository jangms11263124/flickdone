'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import { ArrowRight } from 'lucide-react';
import { Money } from '@/components/ui/amount';
import { Button } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import { useSessionStore } from '@/features/auth/stores/session-store';
import { FileModelViewer } from '@/features/model-viewer/components/file-model-viewer';
import { UploadList } from '@/features/files/components/upload-list';
import { useFileAnalyses } from '@/features/files/hooks/use-file-analyses';
import { useModelUploads } from '@/features/files/hooks/use-model-uploads';
import { useWindowFileDrop } from '@/features/files/hooks/use-window-file-drop';
import type { FileAnalysis } from '@/features/files/api/files-api';
import { describeMeasurements } from '@/features/files/utils/measurements';
import type { LengthUnit } from '@/features/files/utils/model-file';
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
import { useDraftQuote } from '../hooks/use-draft-quote';
import { useEstimatePreview } from '../hooks/use-estimate-preview';
import { useFinalizeGate } from '../hooks/use-finalize-gate';
import { useQuoteInterpret } from '../hooks/use-quote-interpret';
import { DUE_KEY, editedKeys } from '../utils/interpret';
import { copyableOptions, sameOptions } from '../utils/item-options';
import { itemEstimateView, totalEstimateView } from '../utils/live-estimate';
import { QuoteLoadError } from './quote-load-error';
import {
  hasAnalyzingFile,
  isAnalyzing,
  itemReadiness,
  readinessSummary,
} from '../utils/item-readiness';
import { decodeQuoteNo } from '../utils/quote-route';
import { AiRequest } from './ai-request';
import { FileTabs } from './file-tabs';
import { FinalizeConfirm } from './finalize-confirm';
import { FinalizeStatus, finalizeStatusKind } from './finalize-status';
import { ItemConditions } from './item-conditions';
import { EstimateTotal, ItemEstimate } from './live-estimate';
import { RetryAlert } from './retry-alert';

const UNITS: { value: LengthUnit; label: string }[] = [
  { value: 'MM', label: 'mm' },
  { value: 'INCH', label: 'inch' },
];

/**
 * 02 모델 준비 · 제작 조건 (F1-06, F2-01, F1-04는 P1). 파일마다 조건을 고르면 바로 저장하고,
 * 모든 파일이 준비되면 조건을 바꿀 때마다 예상 금액을 다시 계산해 보이고(F2-06), 견적 받기(finalize) → 견적서(/quotes/[quoteNo])로 간다.
 * AI 해석 · 되물음(F1-03 · F1-05)은 제안만 보여 주고, 고객이 고친 칸은 ai.markEdited로 알려 그 칸의 제안을 보여 주지 않게 한다.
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
  // 새로고침해도 interpret를 다시 부르지 않고 불러온 견적의 interpretation으로 회차 · 되물음을 되살린다
  const ai = useQuoteInterpret(quoteNo, {
    quote: draft.quote,
    reload: draft.reload,
    onResult: (result) => draft.setNeedsReview(result.needsReview),
  });
  const [catalog, setCatalog] = useState<{
    materials: Material[];
    finishes: Finish[];
  } | null>(null);
  const [catalogError, setCatalogError] = useState(false);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [selectedNo, setSelectedNo] = useState<number>();
  const [unit, setUnit] = useState<LengthUnit>('MM');
  // 아래 바 금액 자세히 (좁은 화면에서는 아래 바를 펼친다)
  const [detailOpen, setDetailOpen] = useState(false);
  const unitName = useId();
  const fileInput = useRef<HTMLInputElement>(null);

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
  );
  // 운영자 확인 미리 안내는 모든 파일이 준비된 뒤에만 보인다. 분석 중인 파일은 검토 사유로 세지 않아 끝나면 바뀔 수 있다(docs/api.md 5장 estimate)
  const review = summary.allReady ? estimate.preview : null;
  // 검토 대상이면 견적 받기 전에 한 번 더 묻는다. 판정을 기다리는 동안에는 조건을 고치지 못하게 잠근다
  const gate = useFinalizeGate(estimate, draft.finalize);
  // AI가 요청 글을 읽는 동안에도 조건 · 파일을 잠근다. 그사이 견적이 바뀌면 서버가 결과를 버리고(stale) 회차만 쓰며,
  // 마지막 회차면 운영자 확인으로 고정된다 (docs/screens.md 5장 22번)
  const locked = draft.finalizing || gate.checking || ai.interpreting;
  // 해석 중에 판이 바뀌지 않게, 판을 바꾸는 일(저장 · 파일 올리기 · 파일 분석)이 끝난 뒤에 해석을 보낸다.
  // 분석이 끝나면 서버가 품목에 크기(bboxMm)를 넣어 판이 바뀐다 (docs/screens.md 5장 22번)
  let sendWait: string | undefined;
  if (uploads.busy) sendWait = '파일을 다 올리면 보낼 수 있어요';
  else if (
    hasAnalyzingFile(
      items.map((item) => item.file.fileId),
      analyses,
      unavailable,
    )
  ) {
    sendWait = '파일 분석이 끝나면 보낼 수 있어요';
  }
  const addFiles = (files: File[]) => uploads.add(files, unit);
  const { dragging } = useWindowFileDrop(addFiles, !locked);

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

  const selectedIndex = selected ? items.indexOf(selected) : -1;
  const selectedEntry = entries[selectedIndex];
  const selectedEstimate =
    selected && selectedEntry
      ? itemEstimateView(estimate, selected, selectedEntry.readiness)
      : null;
  const totalView = totalEstimateView(estimate);
  // 아래 바 상태 줄이 글 한 줄이면 넓은 화면에서 요약 줄 아래로 내린다(요약 줄이 없으면 그대로)
  const statusBelow =
    selected !== undefined &&
    finalizeStatusKind(summary, review, estimate.checkFailed) === 'text';
  // 합계가 없어지면(실패 · 분석 중) 자세히도 닫는다. 다시 합계가 와도 저절로 펼쳐지지 않게
  if (detailOpen && totalView?.kind !== 'total') setDetailOpen(false);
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

  return (
    <div className="grid gap-6 pt-6 md:pt-8">
      {/* 화면 이름은 위 단계 표시(02 제작 조건)가 보여 준다 (와이어프레임 02) */}
      <h1 className="sr-only">제작 조건</h1>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        {/* 넓은 화면에서는 조건을 내려 고르는 동안에도 미리보기가 보이게 붙여 둔다.
            화면보다 길어지면(올리는 파일 목록 등) 아래 바에 가리지 않게 안에서 내려 본다 */}
        <section
          aria-labelledby="preview-title"
          className="grid grid-cols-[minmax(0,1fr)] overflow-hidden rounded-board border border-border bg-stage lg:sticky lg:top-6 lg:max-h-[calc(100dvh-10rem)] lg:overflow-y-auto"
        >
          <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3">
            <h2
              id="preview-title"
              className="text-label font-semibold text-muted-foreground"
            >
              미리보기
            </h2>
            <div className="ml-auto min-w-0 max-w-full">
              <FileTabs
                items={entries}
                selectedNo={selected?.itemNo}
                onSelect={setSelectedNo}
                onAdd={() => fileInput.current?.click()}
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
            inaccessible={!!selected && inaccessible.has(selected.file.fileId)}
            analysisUnavailable={
              !!selected && unavailable.has(selected.file.fileId)
            }
            onRetryAnalysis={retryAnalyses}
            enabled={sessionReady}
            scopeKey={viewerScope}
          />

          <Measurements
            analysis={selected && analyses[selected.file.fileId]}
            unavailable={!!selected && unavailable.has(selected.file.fileId)}
          />

          {/* 파일을 더 올릴 때 쓰는 단위는 왼쪽, 준비 중인 사양서 첨부는 오른쪽에 둔다.
              화면 어디에 끌어다 놓아도 올라가지만 안내 문구는 두지 않는다(끌면 "놓으면 파일이 추가돼요"가 뜬다) */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border px-4 py-2">
            <fieldset className="flex items-center gap-3" disabled={locked}>
              <legend className="sr-only">추가할 파일 단위</legend>
              <span
                aria-hidden="true"
                className="text-caption text-muted-foreground"
              >
                추가할 파일 단위
              </span>
              {UNITS.map((option) => (
                <label
                  key={option.value}
                  className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-label"
                >
                  <input
                    type="radio"
                    name={unitName}
                    checked={unit === option.value}
                    onChange={() => setUnit(option.value)}
                    className="size-4 accent-primary"
                  />
                  {option.label}
                </label>
              ))}
            </fieldset>
            {/* 사양서 첨부는 PATCH /quotes/{quoteNo}의 specFileId가 붙으면 연다 (P1).
                '준비 중'은 꺼진 버튼 글자 안에 붙인다 (docs/ui-rules.md 2.8) */}
            <Button variant="quiet" disabled className="min-h-11 sm:ml-auto">
              도면 · 사양서 첨부 · 준비 중
            </Button>
          </div>

          {uploads.items.length > 0 && (
            <div className="border-t border-border p-4">
              <UploadList
                items={uploads.items}
                onRetry={uploads.retry}
                onRemove={(key) => uploads.remove([key])}
                disabled={locked}
              />
            </div>
          )}
        </section>

        <section aria-labelledby="conditions-title" className="grid gap-4">
          <h2 id="conditions-title" className="text-page">
            어떻게 제작할까요?
          </h2>
          {draft.saveError && (
            <p
              role="alert"
              className="rounded-card bg-danger-bg p-3 text-label text-danger"
            >
              <Sentences text={draft.saveError} />
            </p>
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
          {items.length > 0 && (
            <AiRequest
              ai={ai}
              quote={draft.quote}
              catalog={catalog}
              onUpdateItem={(itemNo, patch) =>
                void draft.updateItem(itemNo, patch)
              }
              onDueDateChange={(date) => void draft.setDueDate(date)}
              onSelectItem={setSelectedNo}
              reviewShown={review !== null}
              // 저장은 금방 끝나 까닭을 보이지 않고, 올리기 · 분석은 기다리는 까닭을 보인다
              sendDisabled={draft.saving || sendWait !== undefined}
              sendWait={sendWait}
              disabled={locked}
            />
          )}
          {selected && catalog ? (
            <>
              <ItemConditions
                key={selected.itemNo}
                item={selected}
                materials={catalog.materials}
                finishes={catalog.finishes}
                dueDate={draft.quote.requestedDueDate}
                onChange={(patch) => editItem(selected, patch)}
                onDueDateChange={editDueDate}
                onApplyToAll={items.length > 1 ? applyToAll : undefined}
                appliedToAll={items.every((item) =>
                  sameOptions(item.options, selected.options),
                )}
                disabled={locked}
              />
              {selectedEstimate && <ItemEstimate view={selectedEstimate} />}
            </>
          ) : (
            !catalogError && (
              <p className="text-label text-muted-foreground">
                {selected ? '조건을 불러오는 중이에요' : '파일을 추가해주세요'}
              </p>
            )
          )}
        </section>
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
              나의 제작 요청 · 파일 {selectedIndex + 1} / {items.length}
            </p>
            <p className="flex min-w-0 items-baseline gap-1 text-body font-medium">
              <span className="min-w-0 truncate">
                {selected.file.name && (
                  <>
                    <span className="font-mono">{selected.file.name}</span>
                    {' · '}
                  </>
                )}
                {requestConditions(
                  selected,
                  catalog,
                  draft.quote.requestedDueDate,
                )}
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
          compact={!detailOpen}
          className={cn(statusBelow && 'lg:col-start-1 lg:row-start-3')}
        />
        <EstimateTotal
          view={totalView}
          onRetry={estimate.retry}
          requestedDueDate={draft.quote.requestedDueDate}
          open={detailOpen}
          onOpenChange={setDetailOpen}
          className={cn(
            statusBelow && 'lg:col-start-3 lg:row-span-2 lg:row-start-2',
          )}
        />
        <div
          className={cn(
            'grid gap-2 lg:col-start-4 lg:flex',
            items.length > 1 && 'grid-cols-[auto_1fr]',
            statusBelow && 'lg:row-span-2 lg:row-start-2',
          )}
        >
          {/* 파일이 하나면 넘어갈 파일이 없어 두지 않는다 */}
          {items.length > 1 && <Button onClick={goNext}>다음 파일</Button>}
          <Button
            variant="primary"
            onClick={gate.request}
            disabled={
              !summary.allReady ||
              draft.saving ||
              uploads.busy ||
              ai.interpreting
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
        'grid border-t border-border',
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

/**
 * 아래 요약 한 줄 "bracket_v3.stl · 스탠다드 화이트 · 5개 · 연마 · 10-30"(와이어프레임 02)에서
 * 파일 이름 뒤의 조건. 파일 이름은 고정폭 글꼴로 따로 감싼다
 */
function requestConditions(
  item: DraftQuoteItem,
  catalog: { materials: Material[]; finishes: Finish[] } | null,
  dueDate: string | null,
) {
  const { options } = item;
  const material = catalog?.materials.find(
    (m) => m.code === options.materialCode,
  );
  const finishNames = options.finishCodes
    .map((code) => catalog?.finishes.find((f) => f.code === code)?.name ?? code)
    .join(' · ');
  return [
    material?.name ?? '재질 선택 필요',
    options.quantity ? `${options.quantity}개` : '수량 선택 필요',
    finishNames || '기본 후처리',
    dueDate?.slice(5),
  ]
    .filter(Boolean)
    .join(' · ');
}
