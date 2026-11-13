'use client';

import {
  useId,
  useEffect,
  useRef,
  useState,
  useEffectEvent,
  useTransition,
  type ReactNode,
} from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ChevronDown, ArrowRight } from 'lucide-react';
import { ChatComposer } from '@/components/chat/chat-composer';
import { ChatLog } from '@/components/chat/chat-log';
import { ChatCard, ChatNote } from '@/components/chat/chat-message';
import { ExampleChips } from '@/components/chat/example-chips';
import { Button, buttonVariants } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import { useSessionStore } from '@/features/auth/stores/session-store';
import { loginHref } from '@/features/auth/utils/login-redirect';
import { ModelDropZone } from '@/features/files/components/model-drop-zone';
import { UnitField } from '@/features/files/components/unit-field';
import { UploadChips } from '@/features/files/components/upload-chips';
import { UploadList } from '@/features/files/components/upload-list';
import { UploadStage } from '@/features/files/components/upload-stage';
import { useFileAnalyses } from '@/features/files/hooks/use-file-analyses';
import { useModelUploads } from '@/features/files/hooks/use-model-uploads';
import { useReanalyze } from '@/features/files/hooks/use-reanalyze';
import { useWindowFileDrop } from '@/features/files/hooks/use-window-file-drop';
import type { FileAnalysis } from '@/features/files/api/files-api';
import type { UploadItem } from '@/features/files/utils/upload-items';
import {
  setUploadUnit,
  useUploadUnit,
} from '@/features/files/stores/upload-unit-store';
import { describeMeasurements } from '@/features/files/utils/measurements';
import type { LengthUnit } from '@/features/files/utils/model-file';
import { MAX_MODEL_TEXT } from '@/features/model-jobs/api/contract';
import { GenChat } from '@/features/model-jobs/components/gen-chat';
import { GenDoneNotice } from '@/features/model-jobs/components/gen-done-notice';
import {
  GenRemoveConfirm,
  GenStage,
} from '@/features/model-jobs/components/gen-stage';
import { useDoneNotice } from '@/features/model-jobs/hooks/use-done-notice';
import {
  useGenRestore,
  useQuoteGen,
} from '@/features/model-jobs/hooks/use-quote-gen';
import type { GenRestore } from '@/features/model-jobs/utils/gen-session';
import { genChipName, genStatus } from '@/features/model-jobs/utils/gen-status';
import { jobPhase } from '@/features/model-jobs/utils/job-progress';
import {
  MODEL_EXAMPLES_LABEL,
  modelExamples,
} from '@/features/model-jobs/utils/model-examples';
import { hasKeyring } from '@/features/model-jobs/utils/model-versions';
import { FileModelViewer } from '@/features/model-viewer/components/file-model-viewer';
import { cn } from '@/lib/utils';
import { PHONE_QUERY, useMediaQuery } from '@/shared/hooks/use-media-query';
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
import type { ItemPriceState } from '../hooks/use-choice-prices';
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
import { useQuoteEvents } from '../hooks/use-quote-events';
import { useQuoteInterpret } from '../hooks/use-quote-interpret';
import { useSpecAttachment } from '../hooks/use-spec-attachment';
import { itemConditionsLine, recommendedFields } from '../utils/chat-reply';
import {
  DUE_KEY,
  MAX_INTERPRET_TEXT,
  editedKeys,
  isStillApplied,
  textAskPlaceholder,
} from '../utils/interpret';
import { copyableOptions } from '../utils/item-options';
import { itemEstimateView, totalEstimateView } from '../utils/live-estimate';
import {
  hasAnalyzingFile,
  isAnalyzing,
  itemReadiness,
  readinessSummary,
} from '../utils/item-readiness';
import { decodeQuoteNo, quoteEditPath } from '../utils/quote-route';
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
import { EstimateTotal } from './live-estimate';
import { UploadNextStep } from './upload-next-step';
import { QuoteLoadError } from './quote-load-error';
import { QuoteSteps } from './quote-steps';
import { RemoveItemConfirm } from './remove-item-confirm';
import { RetryAlert } from './retry-alert';
import { SpecAttachment } from './spec-attachment';

/** 말로 만드는 모델을 골랐을 때 입력창 안 글 (와이어프레임 GenConfirm · GenResult) */
const GEN_PLACEHOLDER = {
  start: '만들고 싶은 모양을 적어주세요',
  more: '더 바꾸고 싶은 점을 적어주세요',
  edit: '모양을 대화로 고쳐 보세요. 예: 귀를 조금 더 크게',
};

/** 수량이 빈 품목에 채우는 기본 수량 */
const DEFAULT_QUANTITY = 1;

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
  // 말로 만들기 작업 API는 회원 고객만 쓴다 (docs/api.md 14장)
  const member =
    useSessionStore((state) => state.user?.role) === 'CUSTOMER' &&
    sessionStatus === 'authenticated';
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
      member={member}
    />
  );
}

type SessionProps = {
  quoteNo: string;
  viewerScope: string;
  sessionReady: boolean;
  member: boolean;
};

/** 이 탭에 적어 둔 말로 만들기(작업 번호)를 먼저 되살린 뒤 화면을 그린다. 적어 둔 것이 없으면 바로 그린다 (S15P31D110-236) */
/**
 * 02 제작 조건 제목 줄. 01 첫 화면과 같은 자리: 넓은 화면은 단계 표시를 제목 오른쪽, 좁으면 위.
 * 자동으로 넘어온 뒤 할 일을 제목이 말한다. 불러오는 중 · 실패에도 같은 자리에 두어 화면이 뛰지 않게 한다
 */
function EditHeading({ prep = false }: Readonly<{ prep?: boolean }>) {
  return (
    <div className="flex flex-col gap-3 xl:flex-row-reverse xl:items-center xl:justify-between xl:gap-8">
      {/* 모델 준비(파일 추가 · 빈 견적)는 첫 화면과 같은 단계 · 제목이다 (2026-11-13 QA 72번) */}
      <QuoteSteps current={prep ? 'upload' : 'conditions'} className="py-0" />
      {/* 휴대폰은 제목을 한 줄(22px)로 두어 첫 화면에 조건이 더 보이게 한다 */}
      <h1 className="text-section md:text-page">
        {prep ? '무엇을 만들까요?' : '조건을 고르고 견적을 받아주세요'}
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

function QuoteEditSession(props: Readonly<SessionProps>) {
  const restore = useGenRestore(props.quoteNo);
  if (!restore.ready) {
    return (
      <EditFrame>
        <p role="status" className="py-12 text-body text-muted-foreground">
          견적을 불러오는 중이에요
        </p>
      </EditFrame>
    );
  }
  return <QuoteEditBody {...props} restore={restore.value} />;
}

function QuoteEditBody({
  quoteNo,
  viewerScope,
  sessionReady,
  member,
  restore,
}: Readonly<SessionProps & { restore?: GenRestore }>) {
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
  // 크기 · 부피 · 표면적을 보이는 단위. 처음엔 올릴 때 고른 단위 (2026-11-13 QA 71번)
  const [shownUnit, setShownUnit] = useState<LengthUnit>(unit);
  // 아래 바 금액 자세히 (좁은 화면에서는 아래 바를 펼친다)
  const [detailOpen, setDetailOpen] = useState(false);
  // 고객이 고른 탭. 고르기 전에는 나눌 대화가 있으면 AI 대화, 없으면 제작 조건
  const [chosenTab, setChosenTab] = useState<AssistantTab | null>(null);
  const [message, setMessage] = useState('');
  // 읽지 못한 파일 바꾸기: 고른 파일 하나를 올려 품목으로 넣은 뒤 옛 품목을 뺀다. 올리는 파일 key → 바꿀 품목 번호
  const replaceInput = useRef<HTMLInputElement>(null);
  const replaceTarget = useRef<number | null>(null);
  const replacing = useRef(new Map<string, number>());
  // 바꾼 새 품목에 옮길 옛 품목 조건. 새 품목이 견적에 보이면 저장한다(아래 효과)
  const copyOptions = useRef<{
    fileId: string;
    patch: ItemOptionsPatch;
  } | null>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  // 빼기 확인 창에 띄운 품목 · 빼는 중 · 창 안 실패 문구
  const [removing, setRemoving] = useState<DraftQuoteItem | null>(null);
  const [removePending, setRemovePending] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  // 뺀 뒤 확인 창이 닫히면 포커스를 옮길 탭 (뺀 탭은 없어져 ✕로 돌아갈 수 없다). 'empty'면 '파일 선택'
  const focusAfterRemove = useRef<number | 'empty' | null>(null);
  const removeInFlight = useRef(false);
  const previewRef = useRef<HTMLDivElement>(null);
  // 말로 만들기 (P2-06, S15P31D110-236). 견적에 넣기 전 모양은 파일 칩 뒤에 칩 하나로 둔다.
  // genOpen: '추가 ▾ → 말로 만들기'로 연 빈 칩, genPicked: 그 칩을 골랐다(되살린 말로 만들기가 있으면 그 칩부터)
  const [genOpen, setGenOpen] = useState(false);
  const [genPicked, setGenPicked] = useState(restore !== undefined);
  const [genRemoving, setGenRemoving] = useState(false);
  // 빼기 확인 창을 AI 대화의 '새로운 모델 만들기'로 열었는지. 그러면 빼고 나서 칩을 닫지 않고 새 글을 받는다 (S15P31D110-369)
  const [genStartingOver, setGenStartingOver] = useState(false);
  // '파일 추가'를 눌러 모델 준비로 돌아왔다 (아래 prep)
  const [preparing, setPreparing] = useState(false);
  // 휴대폰 AI 대화 시트를 펼쳤는지 (말로 만드는 칩을 볼 때만 시트다)
  const [sheetOpen, setSheetOpen] = useState(false);
  // '이 모양으로 진행'으로 넣은 파일. 견적을 다시 읽으면 그 칩을 고른다
  const [addedFileId, setAddedFileId] = useState<string | null>(null);
  const gen = useQuoteGen({
    quoteNo,
    restore,
    onAdded: (fileId) => {
      setGenOpen(false);
      setGenPicked(false);
      setAddedFileId(fileId);
      setChosenTab('conditions');
      void draft.reload();
    },
  });
  const flow = gen.flow;
  const phone = useMediaQuery(PHONE_QUERY);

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
  // 비동기 콜백(파일 바꾸기)이 그때의 품목을 읽는다
  const draftItemsRef = useRef(items);
  useEffect(() => {
    draftItemsRef.current = items;
  });
  // 바꾼 새 품목이 견적에 보이면 옛 품목 조건을 한 번 저장한다
  const { updateItem } = draft;
  useEffect(() => {
    const pending = copyOptions.current;
    if (!pending) return;
    const added = draft.quote?.items.find(
      (item) => item.file.fileId === pending.fileId,
    );
    if (!added) return;
    copyOptions.current = null;
    void updateItem(added.itemNo, pending.patch);
  }, [draft.quote, updateItem]);
  const selected = items.find((i) => i.itemNo === selectedNo) ?? items[0];
  // 견적에 넣은 모양이 품목으로 들어오면 그 칩을 고른다 (렌더 중 상태 맞추기)
  if (addedFileId) {
    const added = items.find((item) => item.file.fileId === addedFileId);
    if (added) {
      setAddedFileId(null);
      setSelectedNo(added.itemNo);
    }
  }
  const genChip =
    genOpen || flow.state.step !== 'idle' || flow.versions.length > 0;
  // 파일이 없으면 말로 만드는 칩만 있어 그 칩을 보인다
  const genView = genChip && (genPicked || items.length === 0);
  const genJob = flow.state.step === 'job' ? flow.tracked.job : null;
  const genPhase = genJob ? jobPhase(genJob) : null;
  // 만드는 동안은 그 모델의 입력창을 잠근다 (다 만든 뒤 말로 고친다)
  const genMaking = genPhase === 'queued' || genPhase === 'running';
  const genName = genChipName(flow.state, flow.versions);
  const genState = genChip
    ? genStatus(flow.state, genJob, flow.versions, genName)
    : null;
  // 그 모델과 결과 카드가 보이는 동안(넓은 화면은 AI 대화 탭, 휴대폰은 모델 칸이 늘 보임)은 '다 만들었어요' 알림을 띄우지 않는다
  const done = useDoneNotice({
    versions: flow.versions,
    viewing: genView && (phone || (chosenTab ?? 'chat') === 'chat'),
  });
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
  // 분석하지 못한 파일 다시 분석 (S15P31D110-285). 다시 분석 중에는 준비 상태가 '분석 중'이 되어 견적 받기를 막고,
  // 끝나면 준비 상태가 바뀌어 예상 금액 · 재질 금액을 다시 계산한다
  const reanalysis = useReanalyze(restartAnalysis);
  // 다시 분석 실패 문구는 그 파일이 다시 분석에 들어가면 거둔다. 남겨 두면 다시 실패했을 때 지난 문구가 버튼을 막는다 (렌더 중 상태 맞추기)
  for (const fileId of Object.keys(reanalysis.errors)) {
    const analysis = analyses[fileId];
    if (analysis && isAnalyzing(analysis)) reanalysis.clear(fileId);
  }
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

  // 수량이 빈 품목(새로 넣은 파일)은 1개로 채워 저장한다. 고객이 따로 고르지 않아도 금액을 바로 계산한다.
  // 품목마다 한 번만 보낸다(저장이 실패해도 다시 보내며 맴돌지 않게).
  // AI가 해석하는 동안은 보내지 않는다(그사이 견적이 바뀌면 서버가 해석 결과를 버린다). 끝나면 다시 본다
  const quantityDefaulted = useRef(new Set<number>());
  const fillQuantity = useEffectEvent((itemNo: number) => {
    void draft.updateItem(itemNo, { quantity: DEFAULT_QUANTITY });
  });
  useEffect(() => {
    if (ai.interpreting) return;
    for (const item of draft.quote?.items ?? []) {
      if (
        item.options.quantity !== null ||
        quantityDefaulted.current.has(item.itemNo)
      )
        continue;
      quantityDefaulted.current.add(item.itemNo);
      fillQuantity(item.itemNo);
    }
  }, [draft.quote, ai.interpreting]);
  // 빈 파일 칸이면 올린 파일을 바로 넣지 않고 들고 있는다 (아래 addHeld)
  const holdUploads = useRef(false);
  // 들고 있는 올린 파일의 키. 넣으면 뺀다
  const heldKeys = useRef(new Set<string>());
  const addingHeldNow = useRef(false);
  const [addingHeld, startAddingHeld] = useTransition();
  const [heldPick, setHeldPick] = useState<string | null>(null);
  // 올린 파일은 서버 확인이 끝나면 품목으로 넣고, 넣었으면 업로드 목록에서 뺀다.
  // 넣지 못하면 그 파일을 실패로 두어 다시 시도(처음부터 올리기)할 수 있게 한다
  const uploads = useModelUploads({
    maxFiles: MAX_QUOTE_ITEMS - items.length,
    limitMessage: `견적 하나에 파일은 ${MAX_QUOTE_ITEMS}개까지 넣을 수 있어요.`,
    onUploaded: (fileId, key) => {
      // 빈 파일 칸(파일을 다 뺐거나 파일 없이 만든 견적)에서는 견적 시작 화면처럼 올린 파일을 미리보기로 들고 있다가
      // '제작 조건 고르기'를 누르면 한꺼번에 넣는다. 하나 올릴 때마다 넣으면 첫 파일에서 바로 화면이 바뀌었다
      if (holdUploads.current) {
        heldKeys.current.add(key);
        return;
      }
      void draft.addFile(fileId).then((added) => {
        if (!added) {
          uploads.fail(key, '견적에 넣지 못했어요. 다시 시도해주세요.');
          return;
        }
        uploads.remove([key]);
        const oldNo = replacing.current.get(key);
        if (oldNo === undefined) return;
        // 새 파일이 들어온 뒤에 옛 품목을 빼서, 빼기가 실패해도 새 파일은 남는다. 새 칩을 고르고, 고객이 정해 둔 조건(재질 · 수량 · 후처리)을 옮긴다
        replacing.current.delete(key);
        setAddedFileId(fileId);
        const old = draftItemsRef.current.find((item) => item.itemNo === oldNo);
        if (old)
          copyOptions.current = { fileId, patch: copyableOptions(old.options) };
        void draft.removeItem(oldNo).then((result) => {
          if (result.status !== 'removed' && result.status !== 'gone') return;
          forgetApplied(oldNo);
          // 누른 '다른 파일로 바꾸기'가 사라져 포커스가 빠졌으면 새로 고른 칩으로 옮긴다(고객이 옮긴 포커스는 두고)
          requestAnimationFrame(() => {
            if (document.activeElement !== document.body) return;
            previewRef.current
              ?.querySelector<HTMLElement>('[aria-current]')
              ?.focus();
          });
        });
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
  // 분석이 대기 · 실행 중인 동안 견적 변경 신호를 열어 두고, 분석 완료 · 실패 신호를 받으면 3초를 기다리지 않고 바로 다시 읽는다.
  // 3초 다시 읽기는 신호를 놓칠 때를 대비해 그대로 둔다 (docs/api.md 5장 GET /quotes/{quoteNo}/events)
  const analysisRunning = items.some((item) => {
    const analysis = analyses[item.file.fileId];
    return analysis !== undefined && isAnalyzing(analysis);
  });
  useQuoteEvents(quoteNo, sessionReady && analysisRunning, refreshAnalyses);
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
  // 모델 준비: 파일이 없거나(마지막 파일을 뺐거나 파일 없이 만든 견적) '파일 추가'를 눌렀다. 견적 시작 화면과 같은 파일 칸을 두고
  // 오른쪽 AI 대화로는 첫 화면처럼 모델을 만든다. '제작 조건 고르기'를 누르면 올린 파일을 넣고 제작 조건으로 돌아온다 (2026-11-13 QA 72번).
  // 그동안은 파일 칸(ModelDropZone)이 화면 끌어다 놓기를 맡는다 (두 번 올리지 않게). 견적을 불러오는 동안은 그 칸이 없어 이 화면이 받는다.
  // 말로 만드는 칩이 있으면 파일이 없어도 모델 칸을 보인다('파일 추가'를 누르면 그때도 모델 준비)
  const prep =
    draft.quote !== null && (preparing || (items.length === 0 && !genChip));
  const { dragging } = useWindowFileDrop(addFiles, !locked && !prep);
  useEffect(() => {
    holdUploads.current = prep;
  }, [prep]);
  // 빈 파일 칸에서 들고 있던 올린 파일을 올린 차례대로 견적에 넣는다. 넣지 못한 파일은 실패로 두어 다시 시도할 수 있다
  // 하나를 넣으면 빈 칸이 아니게 되어 아래 effect가 다시 부르므로 한 번에 하나만 돈다
  const addHeld = () => {
    if (addingHeldNow.current) return;
    addingHeldNow.current = true;
    startAddingHeld(async () => {
      try {
        for (const item of uploads.items) {
          if (!heldKeys.current.has(item.key)) continue;
          if (item.status !== 'done' || !item.fileId) continue;
          heldKeys.current.delete(item.key);
          const added = await draft.addFile(item.fileId);
          if (added) uploads.remove([item.key]);
          else
            uploads.fail(item.key, '견적에 넣지 못했어요. 다시 시도해주세요.');
        }
      } finally {
        addingHeldNow.current = false;
      }
    });
  };
  // 들고 있는 동안 모델 준비가 끝나면(첫 파일이 들어옴 · 말로 만들기 칩이 생김 등) '제작 조건 고르기' 줄이 사라지므로 바로 넣는다
  const addHeldNow = useEffectEvent(() => {
    if (heldKeys.current.size > 0) addHeld();
  });
  useEffect(() => {
    if (!prep) addHeldNow();
  }, [prep]);
  // 모델 준비 칩: 이미 넣은 파일 뒤에 새로 올린 파일. 이미 넣은 파일은 'item:품목 번호' 키로 둔다
  const prepChips: UploadItem[] = [
    ...items.map((item) => ({
      key: `item:${item.itemNo}`,
      name: item.file.name,
      sizeBytes: 0,
      status: 'done' as const,
      progress: 1,
      fileId: item.file.fileId,
      message: null,
    })),
    ...uploads.items,
  ];
  // 모델 준비 미리보기: 고른 칩, 없으면 마지막 칩
  const heldShown =
    prepChips.find((chip) => chip.key === heldPick) ?? prepChips.at(-1) ?? null;
  const heldItem = items.find(
    (item) => `item:${item.itemNo}` === heldShown?.key,
  );

  if (draft.loadError) {
    return (
      <EditFrame>
        <QuoteLoadError
          {...draft.loadError}
          onRetry={() => void draft.reload()}
        />
      </EditFrame>
    );
  }
  if (!draft.quote) {
    return (
      <EditFrame>
        <p role="status" className="py-12 text-body text-muted-foreground">
          견적을 불러오는 중이에요
        </p>
      </EditFrame>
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
  // 재질 금액은 이 모델 금액이다. 파일이 하나면 합계 미리보기의 합계(부가세 포함)가 곧 그 금액이라 따로 부르지 않고,
  // 여럿이면 재질 칸이 고른 재질도 따로 부른다 (2026-11-13 QA 87번)
  let selectedPrice: MaterialPrice | undefined;
  if (items.length === 1) {
    selectedPrice = estimate.pending ? PRICE_LOADING : NO_PRICE;
    if (selectedEstimate?.kind === 'price' && totalView?.kind === 'total') {
      selectedPrice = selectedEstimate.updating
        ? PRICE_LOADING
        : { kind: 'price', amount: totalView.summary.totalWithVat };
    }
  }
  // 말로 만드는 모양이 견적에 들어가지 않았으면 견적 받기를 막고 그 까닭을 아래 바에 보인다
  const finalSummary = genState
    ? {
        ...summary,
        allReady: false,
        hasNote: true,
        text:
          items.length === 0
            ? genState.todo
            : `${summary.text} · ${genState.todo}`,
      }
    : summary;
  const genTarget = flow.versions[flow.selected] ?? flow.versions[0];
  // 아래 바 상태 줄이 글 한 줄이면 넓은 화면에서 요약 줄 아래로 내린다(요약 줄이 없으면 그대로)
  const statusBelow =
    selected !== undefined &&
    !genView &&
    finalizeStatusKind(finalSummary, review, estimate.checkFailed) === 'text';
  // 넓은 화면 아래 바: 왼쪽에 설명 · 요약 · 상태 줄을 쌓고(2~3줄), 오른쪽 금액 · 버튼은 그 줄 전체에 걸쳐 위아래 가운데에 둔다
  const footerRows = selected !== undefined && !genView;
  const footerSpan = statusBelow
    ? 'lg:row-span-3 lg:row-start-1'
    : 'lg:row-span-2 lg:row-start-1';
  // 좁은 화면 아래 바를 한 줄로 두는 때: 파일 하나 · 자세히 닫힘 · 말로 만드는 칩을 보지 않음
  const footerRow = items.length === 1 && !detailOpen && !genView;
  // 합계가 없어지면(실패 · 분석 중) 자세히도 닫는다. 다시 합계가 와도 저절로 펼쳐지지 않게
  if (detailOpen && totalView?.kind !== 'total') setDetailOpen(false);
  const tab: AssistantTab =
    chosenTab ??
    (genView || prep || quote.requestText?.trim() || quote.interpretation
      ? 'chat'
      : 'conditions');
  // AI가 이 화면에서 채운 값 (새로고침 뒤에는 무엇을 채웠는지 남지 않는다)
  const filled = ai.restored ? null : ai.applied;
  const filledShown = filled !== null && isStillApplied(filled, quote);
  // 원문: 이 화면에서 마지막으로 보낸 글, 없으면 첫 화면에서 쓴 글
  const sourceText = chat.lastText ?? (quote.requestText?.trim() || null);
  const unanswered = chat.asks.filter((ask) => ask.answer === null).length;
  // 회차 한도면 서버가 AI를 부르지 않아 더 보내도 소용없어 입력창을 막는다.
  // 한 번 남으면 글을 쓰는 자리(입력창 아래)에서 미리 알린다 (docs/screens.md 5장 49번)
  let composerHint: string | undefined;
  // 입력창은 AI 대화 탭에만 있어(제작 조건 탭에는 두지 않는다) 조건 칸은 옆 탭이라고 알린다
  if (ai.limitReached) {
    composerHint = '조건은 ‘제작 조건’ 탭에서 골라주세요';
  } else if (ai.roundsLeft === 1)
    composerHint = '한 번 더 보낼 수 있어요. 남은 조건을 모두 적어주세요';
  // AI 대화 탭에 글로만 답할 물음이 하나 남으면 입력창 안 글을 그 물음으로 바꾼다 (docs/screens.md 5장 104번)
  const askPlaceholder =
    tab === 'chat' &&
    !ai.limitReached &&
    !ai.interpreting &&
    chat.pending === null
      ? textAskPlaceholder(chat.asks)
      : null;
  const goNext = () => {
    // 말로 만드는 칩을 보고 있으면 첫 파일로
    const next = genView ? items[0] : items[(selectedIndex + 1) % items.length];
    setGenPicked(false);
    if (next) setSelectedNo(next.itemNo);
  };
  const pickItem = (itemNo: number) => {
    setGenPicked(false);
    setSelectedNo(itemNo);
  };
  // '추가 ▾ → 말로 만들기': 빈 칩을 열고 AI 대화 입력창으로
  const openGen = () => {
    setGenOpen(true);
    setGenPicked(true);
    setChosenTab('chat');
    requestAnimationFrame(() => composerRef.current?.focus());
  };
  const removeGen = () => {
    flow.reset();
    setGenOpen(false);
    setGenPicked(false);
    setGenRemoving(false);
  };
  // '새로운 모델 만들기'(고치는 중에 새로 만들기를 적음): 모양만 빼고 칩은 빈 채로 열어 둔다.
  // 칩까지 닫으면 '추가 ▾ → 말로 만들기'로 다시 열어야 새로 쓸 수 있다
  const startOverGen = () => {
    removeGen();
    setGenStartingOver(false);
    openGen();
  };
  // 말로 만드는 칩을 골랐거나 파일이 없으면 글을 말로 만들기로 보낸다(비회원은 로그인 안내)
  // 모델 준비 동안은 첫 화면처럼 글로 모델을 만든다 (2026-11-13 QA 72번 후속)
  const sendsToGen = genView || prep;
  // 고객이 고친 칸: 저장하고, AI 제안이 이 칸을 덮지 않게 알린다
  const editItem = (item: DraftQuoteItem, patch: ItemOptionsPatch) => {
    ai.markEdited(editedKeys(item, patch));
    void draft.updateItem(item.itemNo, patch);
  };
  const editDueDate = (date: string | null) => {
    ai.markEdited([DUE_KEY]);
    void draft.setDueDate(date);
  };
  // 글은 어느 탭에서 보내도 AI 대화 탭에서 답을 본다
  const send = (text: string) => {
    setMessage('');
    setChosenTab('chat');
    if (sendsToGen) {
      setGenOpen(true);
      setGenPicked(true);
      // 모델 준비에서 보냈으면 말로 만드는 칩을 보며 이어 간다(들고 있던 파일은 넣는다)
      setPreparing(false);
      void flow.send(text);
      return;
    }
    chat.send(text);
  };
  const genMore =
    flow.state.step === 'confirm' ||
    (flow.state.step === 'reply' &&
      flow.state.interpretation.kind === 'NEEDS_CLARIFICATION');
  let genPlaceholder = GEN_PLACEHOLDER.start;
  if (genMore) genPlaceholder = GEN_PLACEHOLDER.more;
  else if (flow.versions.length > 0) genPlaceholder = GEN_PLACEHOLDER.edit;
  let genHint: string | undefined;
  if (!member) genHint = '대화로 만들려면 로그인해주세요';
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
  // 뺀 품목을 AI가 채운 값 되돌리기에서 뺀다
  const forgetApplied = (itemNo: number) => {
    const applied = ai.applied;
    if (!applied?.items.some((change) => change.itemNo === itemNo)) return;
    const rest = applied.items.filter((change) => change.itemNo !== itemNo);
    ai.markApplied(
      rest.length > 0 || applied.dueDate ? { ...applied, items: rest } : null,
    );
  };
  // 모델 준비 칩 빼기: 이미 넣은 파일은 빼기 확인 창으로, 새로 올린 파일은 바로 뺀다
  const removePrepChip = (key: string) => {
    const item = items.find((i) => `item:${i.itemNo}` === key);
    if (item) openRemove(item);
    else uploads.remove([key]);
  };
  // '제작 조건 고르기': 들고 있던 파일을 넣고 제작 조건으로 돌아간다
  const finishPrep = () => {
    addHeld();
    setPreparing(false);
  };
  const openReplace = (itemNo: number) => {
    replaceTarget.current = itemNo;
    replaceInput.current?.click();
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
      forgetApplied(itemNo);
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
  // 재질 · 되물음 선택지 금액은 분석이 끝난 파일만 계산한다. 다른 파일이 분석 중이면 끝난 뒤 부른다(합계가 바뀌어서)
  const priceState = (itemNo: number): ItemPriceState => {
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
  };
  const priceable = (itemNo: number) => priceState(itemNo) === 'ready';

  return (
    // 내용이 짧아도(분석 실패 등) 아래 바가 화면 바닥에 붙게 머리글(휴대폰 57px · 넓은 화면 65px)을 뺀 높이를 채운다
    <div className="flex min-h-[calc(100dvh-3.5625rem)] flex-col gap-6 pt-6 md:min-h-[calc(100dvh-4.0625rem)] md:pt-10 lg:pt-6">
      <EditHeading prep={prep} />

      {/* 넓은 화면은 오른쪽 칸 안에서 조건을 내려 보며, 왼쪽은 파일·치수·첨부 줄을 두고 뷰어가 남은 높이를 채운다.
          휴대폰은 위에서부터 모델 칩 → 미리보기 → 치수 → 단위 → 탭으로 쌓고, 두 칸 모두 틀 없이 화면 끝까지 채운다
          (와이어프레임 v1.1 QuoteNewMobile, docs/ui-rules.md 7.3, docs/screens.md 5장 58번) */}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,28.75rem)]">
        {/* 모델 준비(파일이 없거나 '파일 추가'를 누름)면 첫 화면과 같은 파일 올리기 칸을 둔다 (docs/screens.md 5장 56번, 2026-11-13 QA 72번) */}
        <div ref={previewRef} className="contents">
          {prep ? (
            // 견적 시작 화면과 같은 파일 칸: 이미 넣은 파일 뒤에 새로 올린 파일을 칩 · 3D 미리보기로 보이고, '제작 조건 고르기'를 눌러야 넣는다
            <ModelDropZone
              unit={unit}
              onUnitChange={setUploadUnit}
              onFiles={addFiles}
              disabled={locked || addingHeld}
              // 첫 화면처럼 오른쪽 AI 대화로 모델을 만들 수 있다고 알린다(비회원은 쓰려 할 때 로그인 안내, docs/screens.md 5장 72번)
              textToModel
              onTextToModel={() => composerRef.current?.focus()}
              stage={
                heldItem ? (
                  <FileModelViewer
                    file={heldItem.file}
                    analysis={analyses[heldItem.file.fileId]}
                    inaccessible={inaccessible.has(heldItem.file.fileId)}
                    analysisUnavailable={unavailable.has(heldItem.file.fileId)}
                    onRetryAnalysis={retryAnalyses}
                    enabled={sessionReady}
                    scopeKey={viewerScope}
                  />
                ) : (
                  heldShown && (
                    <UploadStage
                      item={heldShown}
                      file={uploads.fileOf(heldShown.key)}
                      unit={uploads.unitOf(heldShown.key)}
                      onRetry={uploads.retry}
                    />
                  )
                )
              }
              tray={
                prepChips.length > 0 && (
                  <UploadChips
                    items={prepChips}
                    selectedKey={heldShown?.key ?? null}
                    onSelect={setHeldPick}
                    onRemove={removePrepChip}
                    disabled={locked || addingHeld}
                  />
                )
              }
              footerClassName="min-h-14 content-center py-1.5"
            >
              {prepChips.length > 0 && (
                <UploadNextStep
                  creating={addingHeld}
                  createError={null}
                  busy={uploads.busy}
                  doneCount={uploads.fileIds.length + items.length}
                  problemCount={uploads.problemCount}
                  onNext={finishPrep}
                  onRetryCreate={finishPrep}
                  creatingText="견적에 넣는 중이에요"
                />
              )}
            </ModelDropZone>
          ) : (
            <section
              aria-labelledby="preview-title"
              className="flex min-w-0 flex-col overflow-hidden rounded-board border border-border bg-stage max-md:-mx-4 max-md:rounded-none max-md:border-x-0 lg:overflow-clip"
            >
              {/* 휴대폰은 '미리보기' 제목을 읽는 사람에게만 두고 모델 칩 줄이 화면 끝에서 끝까지 옆으로 밀린다 */}
              {/* 머리 줄은 견적 시작 화면과 같다: 높이 56px · '미리보기' 옆에 칩 줄 · 오른쪽 끝 '추가' (S15P31D110-370) */}
              <div className="flex min-h-14 shrink-0 items-center gap-3 border-b border-border px-4 py-0.5 max-md:min-h-0 max-md:p-0">
                <h2
                  id="preview-title"
                  className="shrink-0 text-label font-semibold max-md:sr-only"
                >
                  미리보기
                </h2>
                <div className="flex min-w-0 flex-1">
                  <FileTabs
                    items={entries}
                    selectedNo={genView ? undefined : selected?.itemNo}
                    onSelect={pickItem}
                    // 파일은 모델 준비로 돌아가 더한다 (2026-11-13 QA 72번)
                    onAdd={() => {
                      setHeldPick(null);
                      setPreparing(true);
                      setChosenTab('chat');
                    }}
                    onRemove={openRemove}
                    removeDisabled={locked}
                    addDisabled={locked || items.length >= MAX_QUOTE_ITEMS}
                    reviewItemNos={review?.itemNos}
                    gen={
                      genChip
                        ? {
                            name: genName,
                            badge: genState?.badge ?? null,
                            dot: done.unseen !== null,
                            selected: genView,
                            onSelect: () => setGenPicked(true),
                            // 만드는 동안 · 접수 · 견적에 넣는 중에는 '그만 만들기'를 쓴다
                            onRemove:
                              genMaking ||
                              flow.creating ||
                              flow.state.step === 'interpreting' ||
                              gen.accept.accepting
                                ? undefined
                                : () => setGenRemoving(true),
                          }
                        : undefined
                    }
                  />
                </div>
                {/* 읽지 못한 파일을 바꿀 때 쓰는 칸. 하나만 고른다 */}
                <input
                  ref={replaceInput}
                  type="file"
                  hidden
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = '';
                    const target = replaceTarget.current;
                    replaceTarget.current = null;
                    if (!file || target === null) return;
                    // 바꾸기는 개수가 늘지 않아 파일 상한(MAX_QUOTE_ITEMS)에서도 자리를 하나 더 내준다
                    for (const key of uploads.add([file], unit, 1))
                      replacing.current.set(key, target);
                  }}
                />
              </div>

              {/* 다른 모델 · 제작 조건을 보는 동안 다 만들면 모델 칸 왼쪽 아래에 알린다(와이어프레임 v1.1).
                  화면 읽기가 알림을 읽도록 알림 칸은 늘 그려 둔다 (docs/screens.md 5장 43번) */}
              <div className="relative flex flex-col lg:min-h-0 lg:flex-1">
                {genView ? (
                  <GenStage flow={flow} />
                ) : (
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
                    reanalyze={
                      selected && {
                        pending: reanalysis.pending.has(selected.file.fileId),
                        error: reanalysis.errors[selected.file.fileId] ?? null,
                        // AI가 읽는 동안 분석이 바뀌면 판이 바뀌어 결과가 버려진다 (docs/screens.md 5장 22번)
                        disabled: locked,
                        onReanalyze: () =>
                          reanalysis.reanalyze(selected.file.fileId),
                      }
                    }
                    enabled={sessionReady}
                    scopeKey={viewerScope}
                    // 휴대폰 첫 화면에 조건이 보이게 미리보기를 낮추고 단위를 뷰어에 겹쳐 쓴다
                    compactPhone
                    replace={
                      selected && {
                        onReplace: () => openReplace(selected.itemNo),
                        disabled: locked || uploads.busy,
                      }
                    }
                  />
                )}
                <div className="pointer-events-none absolute inset-x-3 bottom-3 z-10 flex [&_section]:pointer-events-auto">
                  <GenDoneNotice
                    name={genName}
                    versions={flow.versions}
                    index={done.notice}
                    onView={() => {
                      setGenPicked(true);
                      setChosenTab('chat');
                    }}
                    onDismiss={done.dismiss}
                  />
                </div>
              </div>

              {!genView && (
                <Measurements
                  unit={shownUnit}
                  analysis={selected && analyses[selected.file.fileId]}
                  unavailable={
                    !!selected && unavailable.has(selected.file.fileId)
                  }
                />
              )}

              {/* 선택한 파일의 단위는 왼쪽, 사양서 첨부는 오른쪽에 둔다.
              화면 어디에 끌어다 놓아도 올라가지만 안내 문구는 두지 않는다(끌면 "놓으면 파일이 추가돼요"가 뜬다).
              높이는 단위 칸(44px) + 위아래 6px로 오른쪽 입력창 위 선과 맞춘다(docs/ui-rules.md 2.16, S15P31D110-380) */}
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-t border-border px-4 py-1.5 sm:gap-x-4">
                {selected && !genView ? (
                  // 위 크기 · 부피 · 표면적을 보이는 단위만 바꾼다. 파일 · 금액은 그대로다 (2026-11-13 QA 71번)
                  <UnitField
                    label="표시 단위"
                    value={shownUnit}
                    onValueChange={setShownUnit}
                    className="gap-3"
                  />
                ) : (
                  <UnitField
                    label="추가할 파일 단위"
                    value={unit}
                    onValueChange={setUploadUnit}
                    disabled={locked}
                    className="gap-3"
                  />
                )}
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
          // 휴대폰은 틀 없이 화면 끝까지 채우고 내용 높이대로 둔다 (docs/ui-rules.md 7.3). 첫 화면(QuoteStart)은 그대로.
          // 말로 만드는 칩을 보는 동안은 화면 아래 낮은 시트(40%)로 올려 모델과 대화를 함께 보이고, 손잡이로 펼친다 (docs/screens.md 5장 73번)
          className={
            genView
              ? cn(
                  'max-md:fixed max-md:inset-x-0 max-md:bottom-20 max-md:z-30 max-md:max-h-[calc(100dvh-5rem)] max-md:min-h-0 max-md:rounded-t-board max-md:rounded-b-none max-md:border-x-0 max-md:border-b-0 max-md:shadow-dialog lg:h-[clamp(28rem,calc(100dvh-17.125rem),52rem)]',
                  sheetOpen ? 'max-md:h-[85dvh]' : 'max-md:h-[40dvh]',
                )
              : 'max-md:-mx-4 max-md:min-h-0 max-md:rounded-none max-md:border-0 max-md:bg-background lg:h-[clamp(28rem,calc(100dvh-17.125rem),52rem)]'
          }
          top={
            genView && (
              <SheetHandle
                open={sheetOpen}
                onToggle={() => setSheetOpen((open) => !open)}
              />
            )
          }
          tab={tab}
          onTabChange={setChosenTab}
          composerRef={composerRef}
          // 조건을 고르는 탭에는 입력창을 두지 않는다(고정 높이 칸에서 수량 · 수령일 · 후처리를 밀었다). 글은 바로 옆 'AI 대화' 탭에서 쓴다
          composerOnConditions={false}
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
            // 모델 준비 동안도 말로 만들기 대화를 둔다. 첫 화면처럼 글로 모델을 만든다 (2026-11-13 QA 72번 후속)
            genView || prep ? (
              <>
                <ChatLog
                  label="AI 대화"
                  intro={
                    flow.state.step === 'idle' &&
                    flow.versions.length === 0 && (
                      <GenIntro member={member} quoteNo={quote.quoteNo} />
                    )
                  }
                  scrollKey={`${flow.versions.length}:${flow.state.step}:${gen.accept.error ?? ''}`}
                  className="flex-1 px-4"
                >
                  {member && (
                    <GenChat
                      flow={flow}
                      proceed={{
                        proceed: (jobId) => void gen.accept.proceed(jobId),
                        accepting: gen.accept.accepting,
                        error: gen.accept.error,
                        inFooter: true,
                      }}
                      onOpenConditions={() => setChosenTab('conditions')}
                      onStartOver={() => {
                        setGenStartingOver(true);
                        setGenRemoving(true);
                      }}
                    />
                  )}
                </ChatLog>
                {flow.versions.length > 0 && (
                  <ExampleChips
                    label={MODEL_EXAMPLES_LABEL}
                    examples={modelExamples(
                      hasKeyring(flow.versions, flow.selected),
                    )}
                    onPick={pickExample}
                    disabled={genMaking}
                    className="px-4"
                  />
                )}
              </>
            ) : (
              <ConditionsChat
                chat={chat}
                ai={ai}
                quote={quote}
                catalog={catalog}
                priceState={priceState}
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
            )
          }
          conditions={
            // 열 최소 폭 0: 안의 긴 글(파일 이름 등)이 열을 넓혀 탭 칸이 옆으로 넘치지 않게 (docs/ui-rules.md 4.2)
            <div className="grid grid-cols-1 gap-5 pb-4 lg:gap-4">
              {/* 읽는 동안 조건 · 파일은 잠근다 (그사이 견적이 바뀌면 결과가 버려지고 회차만 쓰인다).
                  문구와 함께 새로 그리면 읽히지 않아 상태 영역은 늘 두고 글만 바꾼다 (docs/ui-rules.md 10.4) */}
              <p
                role="status"
                className={
                  ai.interpreting
                    ? 'text-label text-muted-foreground'
                    : 'sr-only'
                }
              >
                {ai.interpreting && (
                  <Sentences text="AI가 요청 글을 읽고 있어요. 다 읽으면 조건을 고칠 수 있어요." />
                )}
              </p>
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
              {prep ? (
                // 모델 준비 동안은 조건을 고르지 않는다. 다음 할 일은 파일 칸 아래 '제작 조건 고르기'다
                <p className="text-label text-muted-foreground">
                  파일을 올리고 제작 조건 고르기를 누르면 조건을 고를 수 있어요.
                </p>
              ) : genView ? (
                // 말로 만드는 모양은 아직 견적 품목이 아니라 조건을 고를 수 없다
                <p className="text-label text-muted-foreground">
                  모양을 확정하면 조건을 고를 수 있어요.
                </p>
              ) : selectedEntry?.readiness === 'replace' ? (
                // 읽지 못한 파일은 견적을 받을 수 없어 조건 칸을 두지 않는다(못 쓰는 칸을 잠가 두면 칸 안에 누를 것이 없어
                // 키보드로 내려 볼 수도 없다). 바꾸는 버튼은 미리보기 자리에 있다
                <p className="text-label text-muted-foreground">
                  파일을 바꾸면 조건을 고를 수 있어요
                </p>
              ) : selected && catalog ? (
                <>
                  <ItemConditions
                    key={selected.itemNo}
                    quoteNo={quote.quoteNo}
                    item={selected}
                    materials={catalog.materials}
                    finishes={catalog.finishes}
                    dueDate={quote.requestedDueDate}
                    expectedDueDate={
                      totalView?.kind === 'total' && !totalView.summary.partial
                        ? totalView.summary.expectedDueDate
                        : null
                    }
                    onChange={(patch) => editItem(selected, patch)}
                    onDueDateChange={editDueDate}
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
                  {/* '이 파일 예상 금액 · 재질을 고르면 계산해요' 줄은 두지 않는다. 할 일은 아래 바 상태 줄이 알린다 */}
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
              // 파일 칩을 고르면 조건 글, 말로 만드는 칩이면 모양 글을 받는다 (docs/screens.md 5장 46번 · 72번)
              placeholder={
                sendsToGen
                  ? genPlaceholder
                  : (askPlaceholder ?? CONDITION_PLACEHOLDER)
              }
              value={message}
              onValueChange={setMessage}
              onSend={send}
              inputRef={composerRef}
              hint={sendsToGen ? genHint : composerHint}
              disabled={
                draft.finalizing ||
                gate.checking ||
                (sendsToGen
                  ? !member || genMaking || flow.creating
                  : ai.limitReached)
              }
              sending={
                sendsToGen
                  ? flow.state.step === 'interpreting'
                  : ai.interpreting
              }
              maxLength={sendsToGen ? MAX_MODEL_TEXT : MAX_INTERPRET_TEXT}
            />
          }
        />
      </div>

      {/* 휴대폰 시트가 덮는 만큼 아래를 비워 모델 칸 끝까지 내려 볼 수 있게 한다 */}
      {genView && (
        <div
          aria-hidden="true"
          className={cn('md:hidden', sheetOpen ? 'h-[85dvh]' : 'h-[40dvh]')}
        />
      )}

      {/* 넓은 화면에서는 요약 줄을 금액 · 버튼과 같은 줄에 맞추고, 작은 설명만 그 위에 둔다.
          준비 상태 글은 요약 줄 아래에 두고 금액 · 버튼은 두 줄 가운데에 맞춘다. 운영자 확인 상자는 금액 왼쪽(2열)에 둔다.
          금액이 없을 때도 버튼은 오른쪽 끝(4열)에 둔다.
          내용은 본문 폭에 맞추고, 바탕 · 위 선만 화면 끝까지 칠한다(border-image 바깥 칠은 가로 스크롤을 만들지 않는다).
          모델 준비 동안은 첫 화면처럼 두지 않는다. 다음 할 일은 파일 칸 아래 '제작 조건 고르기'다 (2026-11-13 QA 72번) */}
      {!prep && (
        <footer
          className={cn(
            // 휴대폰은 금액 줄과 버튼 줄 사이를 좁혀 아래 바가 화면을 덜 가리게 한다
            'sticky bottom-0 z-10 mt-auto grid gap-3 py-3 max-lg:gap-1.5 max-lg:py-2.5 [border-image:linear-gradient(var(--color-border)_0_1px,var(--color-background)_0)_fill_0//0_100vmax] lg:grid-cols-[minmax(0,1fr)_auto_auto_auto] lg:items-center lg:gap-x-4 lg:gap-y-0.5',
            // 좁은 화면에서 파일이 하나면 금액(이름은 위에 쌓음)과 견적 받기를 한 줄에 둔다(아래 바 122 → 74px).
            // 첫 화면에 조건이 보이게 하려는 것이다. 자세히를 펼치거나 '다음 모델'이 있으면 전처럼 줄을 나눈다
            footerRow &&
              'max-lg:grid-cols-[minmax(0,1fr)_auto] max-lg:items-center',
            // 휴대폰에서도 모양 확정과 견적 받기를 고정 하단 바에 둔다
            genView &&
              'max-md:fixed max-md:inset-x-0 max-md:z-40 max-md:min-h-20 max-md:bg-background max-md:px-4',
          )}
        >
          {/* 좁은 화면에서는 요약 줄을 읽는 사람에게만 남긴다(바로 위 조건 칸과 같은 내용) */}
          {selected && !genView && (
            <div className="min-w-0 max-lg:sr-only lg:contents">
              <p className="text-caption leading-4 text-muted-foreground lg:col-start-1">
                나의 제작 요청 · 모델 {selectedIndex + 1} / {items.length}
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
                  {itemConditionsLine(
                    selected,
                    catalog,
                    quote.requestedDueDate,
                  )}
                </span>
                {/* 파일 금액은 두지 않는다. 아래 바 금액은 합계(부가세 포함) 하나로 두어 어느 쪽이 낼 돈인지 헷갈리지 않게 한다.
                  파일 금액은 '자세히'에 있다 (docs/ui-rules.md 3.15) */}
              </p>
            </div>
          )}
          <FinalizeStatus
            summary={finalSummary}
            review={review}
            dueDateReview={
              totalView?.kind === 'total' &&
              !totalView.summary.partial &&
              !!totalView.summary.expectedDueDate &&
              !!quote.requestedDueDate &&
              totalView.summary.expectedDueDate > quote.requestedDueDate
            }
            checkFailed={estimate.checkFailed}
            specNote={
              spec.unread && !ai.limitReached
                ? 'AI 대화로 사양서를 먼저 보내주세요.'
                : undefined
            }
            compact={!detailOpen}
            className={cn(
              genView && 'sr-only',
              footerRow && 'max-lg:col-span-full',
              statusBelow && 'lg:col-start-1 lg:row-start-3',
              // 운영자 확인 상자는 금액 왼쪽에 두고 아래 바 전체 높이 가운데에 맞춘다
              footerRows &&
                !statusBelow &&
                'lg:col-start-2 lg:row-span-2 lg:row-start-1',
            )}
          />
          <EstimateTotal
            view={genView ? null : totalView}
            onRetry={estimate.retry}
            requestedDueDate={quote.requestedDueDate}
            open={detailOpen}
            onOpenChange={setDetailOpen}
            stackPhone={footerRow}
            showDue={false}
            className={cn(footerRows && footerSpan, 'lg:col-start-3')}
          />
          <div
            className={cn(
              'grid gap-2 lg:col-start-4 lg:flex',
              // 좁은 화면은 두 버튼을 같은 폭으로 나눈다 (docs/ui-rules.md 7.2)
              (items.length > 1 || (genView && genTarget)) && 'grid-cols-2',
              footerRow && 'max-lg:col-start-2',
              footerRows && footerSpan,
            )}
          >
            {/* 파일이 하나면 넘어갈 모델이 없어 두지 않는다 */}
            {genView && genTarget && (
              <Button
                variant="primary"
                onClick={() => void gen.accept.proceed(genTarget.job.jobId)}
                loading={gen.accept.accepting}
                loadingText="견적에 넣는 중"
                disabled={genMaking || flow.state.step === 'interpreting'}
              >
                이 모양으로 진행
                <ArrowRight aria-hidden="true" />
              </Button>
            )}
            {!genView && items.length > 1 && (
              <Button onClick={goNext}>다음 모델</Button>
            )}
            <Button
              variant="primary"
              onClick={gate.request}
              disabled={
                !finalSummary.allReady ||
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
              className="text-label text-danger max-lg:col-span-full lg:col-span-4 lg:mt-2"
            >
              <Sentences text={draft.finalizeError} />
            </p>
          )}
        </footer>
      )}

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

      <GenRemoveConfirm
        name={genName}
        open={genRemoving}
        onOpenChange={(open) => {
          setGenRemoving(open);
          if (!open) setGenStartingOver(false);
        }}
        onConfirm={genStartingOver ? startOverGen : removeGen}
      />
    </div>
  );
}

/**
 * 휴대폰 AI 대화 시트의 손잡이. 누르면 시트를 펼치거나 접는다(지난 대화 · 제작 조건 탭을 크게 본다).
 * 끌어 올리기는 돌리기 · 스크롤과 겹쳐 두지 않고 누르기만 받는다. 넓은 화면에는 시트가 아니라 두지 않는다
 */
function SheetHandle({
  open,
  onToggle,
}: Readonly<{ open: boolean; onToggle: () => void }>) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-label={open ? 'AI 대화 작게 보기' : 'AI 대화 크게 보기'}
      onClick={onToggle}
      className="flex min-h-11 w-full shrink-0 items-center justify-center md:hidden"
    >
      <span aria-hidden="true" className="h-1 w-10 rounded-full bg-input" />
    </button>
  );
}

/**
 * 말로 만드는 칩을 막 열었을 때 AI 대화 맨 위 안내. 비회원은 말로 만들기를 쓸 수 없어(작업 API는 회원 고객만) 로그인을 안내한다
 */
function GenIntro({
  member,
  quoteNo,
}: Readonly<{ member: boolean; quoteNo: string }>) {
  if (!member) {
    return (
      <ChatCard title="대화로 만들려면 로그인해주세요">
        <div className="flex justify-end">
          <Link
            href={loginHref(quoteEditPath(quoteNo))}
            className={buttonVariants({ size: 'sm' })}
          >
            로그인
          </Link>
        </div>
      </ChatCard>
    );
  }
  return (
    <ChatCard title="만들고 싶은 모양을 적어주세요">
      <p className="text-foreground">
        <Sentences text="피규어 · 키링 · 소품처럼 모양이 중요한 물건에 잘 맞아요." />
      </p>
      <ChatNote>치수가 정확해야 하는 부품은 파일로 올려주세요.</ChatNote>
    </ChatCard>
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
        'flex shrink-0 flex-wrap gap-x-4 gap-y-1 border-t border-border px-4 py-2 sm:grid sm:gap-0 sm:p-0',
        MEASUREMENT_COLUMNS[rows.length],
      )}
    >
      {rows.map((row) => (
        <div
          key={row.term}
          className="flex min-w-0 items-baseline gap-1.5 border-border sm:px-4 sm:py-2 sm:not-first:border-l"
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
