'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import {
  ArrowRight,
  Box,
  CircleCheck,
  FileText,
  TriangleAlert,
  Upload,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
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
import { MAX_QUOTE_ITEMS, type DraftQuoteItem } from '../api/quotes-api';
import { useDraftQuote } from '../hooks/use-draft-quote';
import { copyableOptions } from '../utils/item-options';
import {
  isAnalyzing,
  itemReadiness,
  readinessSummary,
} from '../utils/item-readiness';
import { FileTabs } from './file-tabs';
import { ItemConditions } from './item-conditions';

const UNITS: { value: LengthUnit; label: string }[] = [
  { value: 'MM', label: 'mm' },
  { value: 'INCH', label: 'inch' },
];

/**
 * 02 파일 올리기 · 제작 조건 (F1-06, F2-01, F1-04는 P1). 파일마다 조건을 고르면 바로 저장하고,
 * 모든 파일이 준비되면 견적 받기(finalize) → 견적서(/quotes/[quoteNo])로 간다.
 * 3D 뷰어는 치형 담당 컴포넌트(S15P31D110-48 · 56)가 오면 자리에 끼운다. AI 해석 · 되물음(F1-03 · F1-05)은 별도 작업
 */
/** 주소의 견적 번호. 깨진 % 시퀀스면 그대로 써서 서버가 "찾을 수 없음"으로 답하게 한다 */
function decodeSegment(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function QuoteEdit() {
  const { quoteNo } = useParams<{ quoteNo: string }>();
  const draft = useDraftQuote(decodeSegment(quoteNo));
  const [catalog, setCatalog] = useState<{
    materials: Material[];
    finishes: Finish[];
  } | null>(null);
  const [catalogError, setCatalogError] = useState(false);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [selectedNo, setSelectedNo] = useState<number>();
  const [unit, setUnit] = useState<LengthUnit>('MM');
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
  const { analyses, unavailable } = useFileAnalyses(
    items.map((i) => i.file.fileId),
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
        else uploads.fail(key, '견적에 넣지 못했어요. 다시 시도해 주세요.');
      });
    },
  });
  const locked = draft.finalizing;
  const addFiles = (files: File[]) => uploads.add(files, unit);
  const { dragging } = useWindowFileDrop(addFiles, !locked);

  if (draft.loadError) {
    return (
      <div role="alert" className="grid justify-items-start gap-3 py-12">
        <p className="text-body">{draft.loadError}</p>
        <Button onClick={() => void draft.reload()}>다시 시도</Button>
      </div>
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
  const goNext = () => {
    const next = items[(selectedIndex + 1) % items.length];
    if (next) setSelectedNo(next.itemNo);
  };
  const applyToAll = () => {
    if (!selected) return;
    const patch = copyableOptions(selected.options);
    for (const item of items) {
      if (item.itemNo !== selected.itemNo)
        void draft.updateItem(item.itemNo, patch);
    }
  };

  return (
    <div className="grid gap-6 pt-6 md:pt-8">
      {/* 화면 이름은 위 단계 표시(02 제작 조건)가 보여 준다 (와이어프레임 02) */}
      <h1 className="sr-only">제작 조건</h1>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <section
          aria-labelledby="preview-title"
          className="grid overflow-hidden rounded-board border border-border bg-stage"
        >
          <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3">
            <h2
              id="preview-title"
              className="flex items-center gap-2 text-label font-semibold text-muted-foreground"
            >
              <Box className="size-4" aria-hidden="true" />
              미리보기
            </h2>
            <div className="ml-auto">
              <FileTabs
                items={entries}
                selectedNo={selected?.itemNo}
                onSelect={setSelectedNo}
                onAdd={() => fileInput.current?.click()}
                addDisabled={locked || items.length >= MAX_QUOTE_ITEMS}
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

          {/* 3D 뷰어 자리: 치형 담당 컴포넌트(S15P31D110-48 · 56)를 여기에 끼운다 */}
          <div
            data-slot="model-viewer"
            className="grid min-h-64 place-items-center gap-2 bg-canvas px-4 py-10 text-center md:min-h-80"
          >
            <Box className="size-10 text-muted-foreground" aria-hidden="true" />
            <p className="text-label text-muted-foreground">
              3D 미리보기는 준비 중이에요
            </p>
          </div>

          <Measurements
            analysis={selected && analyses[selected.file.fileId]}
            unavailable={!!selected && unavailable.has(selected.file.fileId)}
          />

          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border px-4 py-3">
            <fieldset className="flex items-center gap-3" disabled={locked}>
              <legend className="sr-only">추가할 파일 단위</legend>
              <span
                aria-hidden="true"
                className="text-caption text-muted-foreground"
              >
                단위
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
            {/* 사양서 첨부는 PATCH /quotes/{quoteNo}의 specFileId가 붙으면 연다 (P1, 준비 중) */}
            <Button
              variant="quiet"
              disabled
              aria-describedby="spec-pending"
              className="min-h-11"
            >
              <FileText aria-hidden="true" />
              도면 · 사양서 첨부
            </Button>
            <span
              id="spec-pending"
              className="text-caption text-muted-foreground"
            >
              준비 중
            </span>
            <p className="ml-auto text-caption text-muted-foreground">
              다른 파일은 화면 어디에 끌어다 놓아도 올라가요
            </p>
          </div>

          {uploads.items.length > 0 && (
            <div className="border-t border-border p-4">
              <UploadList
                items={uploads.items}
                onRetry={uploads.retry}
                onRetryNow={uploads.retryNow}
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
              className="flex items-start gap-1.5 rounded-card bg-danger-bg p-3 text-label text-danger"
            >
              <TriangleAlert
                className="mt-0.5 size-4 shrink-0"
                aria-hidden="true"
              />
              {draft.saveError}
            </p>
          )}
          {catalogError && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-card bg-danger-bg p-3"
            >
              <p className="text-label text-danger">
                재질 · 후처리 목록을 불러오지 못했어요.
              </p>
              <Button
                onClick={() => {
                  setCatalogError(false);
                  setCatalogAttempt((attempt) => attempt + 1);
                }}
              >
                다시 불러오기
              </Button>
            </div>
          )}
          {selected && catalog ? (
            <ItemConditions
              key={selected.itemNo}
              item={selected}
              materials={catalog.materials}
              finishes={catalog.finishes}
              dueDate={draft.quote.requestedDueDate}
              onChange={(patch) =>
                void draft.updateItem(selected.itemNo, patch)
              }
              onDueDateChange={(date) => void draft.setDueDate(date)}
              onApplyToAll={items.length > 1 ? applyToAll : undefined}
              disabled={locked}
            />
          ) : (
            !catalogError && (
              <p className="text-label text-muted-foreground">
                {selected ? '조건을 불러오는 중이에요' : '파일을 추가해 주세요'}
              </p>
            )
          )}
        </section>
      </div>

      <footer className="sticky bottom-0 z-10 -mx-4 grid gap-3 border-t border-border bg-background px-4 py-3 md:-mx-8 md:px-8 lg:flex lg:items-center lg:gap-4">
        {selected && (
          <div className="min-w-0 lg:flex-1">
            <p className="text-caption text-muted-foreground">
              나의 제작 요청 · 파일 {selectedIndex + 1} / {items.length}
            </p>
            <p className="truncate text-title font-semibold">
              {requestLine(selected, catalog, draft.quote.requestedDueDate)}
            </p>
          </div>
        )}
        <p
          role="status"
          className={cn(
            'flex items-start gap-1.5 text-label',
            summary.allReady ? 'text-success' : 'text-warning',
          )}
        >
          {summary.allReady ? (
            <CircleCheck
              className="mt-0.5 size-4 shrink-0"
              aria-hidden="true"
            />
          ) : (
            <TriangleAlert
              className="mt-0.5 size-4 shrink-0"
              aria-hidden="true"
            />
          )}
          {summary.text}
        </p>
        <div className="grid grid-cols-[auto_1fr] gap-2 lg:flex">
          <Button onClick={goNext} disabled={items.length < 2}>
            다음 파일
            <ArrowRight aria-hidden="true" />
          </Button>
          <Button
            variant="primary"
            onClick={draft.finalize}
            disabled={!summary.allReady || draft.saving || uploads.busy}
            loading={draft.finalizing}
            loadingText="견적 받는 중"
          >
            견적 받기
            <ArrowRight aria-hidden="true" />
          </Button>
        </div>
        {draft.finalizeError && (
          <p role="alert" className="text-label text-danger lg:basis-full">
            {draft.finalizeError}
          </p>
        )}
      </footer>

      {dragging && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-4 z-20 grid place-items-center rounded-board border-2 border-dashed border-primary bg-background/80"
        >
          <p className="flex items-center gap-2 text-title font-semibold">
            <Upload className="size-5" aria-hidden="true" />
            놓으면 파일이 추가돼요
          </p>
        </div>
      )}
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

/** 아래 요약 한 줄: "bracket_v3.stl · 스탠다드 화이트 · 5개 · 연마 · 10-30" (와이어프레임 02) */
function requestLine(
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
    item.file.name,
    material?.name ?? '재질 선택 필요',
    options.quantity ? `${options.quantity}개` : '수량 선택 필요',
    finishNames || '기본 후처리',
    dueDate?.slice(5),
  ]
    .filter(Boolean)
    .join(' · ');
}
