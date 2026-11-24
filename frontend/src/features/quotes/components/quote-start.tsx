'use client';

import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ChatComposer } from '@/components/chat/chat-composer';
import { ChatLog } from '@/components/chat/chat-log';
import { ChatBubble, ChatCard } from '@/components/chat/chat-message';
import { buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useSession } from '@/features/auth/hooks/use-session';
import { ModelDropZone } from '@/features/files/components/model-drop-zone';
import { nameStem } from '@/features/files/components/rename-file';
import { UploadChips } from '@/features/files/components/upload-chips';
import { UploadStage } from '@/features/files/components/upload-stage';
import { loginHref } from '@/features/auth/utils/login-redirect';
import { useModelUploads } from '@/features/files/hooks/use-model-uploads';
import type { LengthUnit } from '@/features/files/utils/model-file';
import type { UploadItem } from '@/features/files/utils/upload-items';
import { MAX_MODEL_TEXT } from '@/features/model-jobs/api/contract';
import { fetchModelJob } from '@/features/model-jobs/api/model-jobs-api';
import { GenChat } from '@/features/model-jobs/components/gen-chat';
import { GenDoneNotice } from '@/features/model-jobs/components/gen-done-notice';
import { GenResultStage } from '@/features/model-jobs/components/gen-result-stage';
import {
  GenRemoveConfirm,
  GenStage,
  renderJobViewer,
} from '@/features/model-jobs/components/gen-stage';
import { GenUploadChip } from '@/features/model-jobs/components/gen-upload-chip';
import { useDoneNotice } from '@/features/model-jobs/hooks/use-done-notice';
import {
  useGenRestore,
  useStartGen,
  type StartGen,
} from '@/features/model-jobs/hooks/use-quote-gen';
import type { TextToModelStep } from '@/features/model-jobs/hooks/use-text-to-model';
import {
  NEW_QUOTE_SCOPE,
  markStartReload,
  readGenRecord,
  readStartReload,
  writeGenRecord,
  type GenRestore,
} from '@/features/model-jobs/utils/gen-session';
import {
  GEN_CONFIRM_TEXT,
  genPending,
  genSendTarget,
  readMadeModel,
  writeMadeFile,
  writeMadeModel,
  type MadeModel,
} from '@/features/model-jobs/utils/gen-limit';
import {
  genChipName,
  genStatus,
  type GenStatus,
} from '@/features/model-jobs/utils/gen-status';
import { isConditionText } from '@/features/model-jobs/utils/job-messages';
import { jobPhase } from '@/features/model-jobs/utils/job-progress';
import {
  hasResult,
  type ModelVersion,
} from '@/features/model-jobs/utils/model-versions';
import { sentTexts } from '@/features/model-jobs/utils/sent-texts';
import { MAX_QUOTE_ITEMS, createQuote } from '../api/quotes-api';
import { useRecentQuotes } from '../hooks/use-recent-quotes';
import { createQuoteErrorMessage } from '../utils/create-quote-error-message';
import { GenSwitchOverlay } from './gen-switch-overlay';
import { MAX_INTERPRET_TEXT } from '../utils/interpret';
import { quoteEditPath } from '../utils/quote-route';
import {
  ASSISTANT_COMPOSER,
  AssistantPanel,
  type AssistantTab,
} from './assistant-panel';
import { useFlashNotice } from './flash-notice';
import { QuoteSteps } from './quote-steps';
import { RecentQuotes } from './recent-quotes';
import { UploadNextStep } from './upload-next-step';

/** 칩 줄에서 말로 만드는 칩을 고른 키 (올린 파일 칩 키와 겹치지 않는다) */
const GEN_KEY = 'gen';

/** 칩 줄에서 확정한 말로 만든 모델 칩을 고른 키 */
const MADE_KEY = 'made';

/** 비회원이 파일을 올리기 전 막힌 입력창 안 글 (S15P31D110-370) */
const GUEST_PLACEHOLDER = '대화로 만들려면 로그인해주세요';

/** 확인 카드 · 되물음을 본 뒤 입력창 안 글 (와이어프레임 GenConfirm) */
const MORE_PLACEHOLDER = '더 바꾸고 싶은 점을 적어주세요';

/** 다 만든 모양을 고칠 때 입력창 안 글 (와이어프레임 GenResult) */
const EDIT_PLACEHOLDER = '모양을 대화로 고쳐 보세요. 예: 귀를 조금 더 크게';

type Note = { key: string; text: string };

// 탭 저장소는 바뀌어도 알려 주지 않는다. 브라우저에서 그리는지만 본다
const subscribeNever = () => () => {};
const onClient = () => true;
const onServer = () => false;

/** 첫 화면 기록(말로 만들기 · 확정한 모델)을 지운다 */
function clearStartRecords() {
  writeGenRecord(NEW_QUOTE_SCOPE, null);
  writeMadeModel(NEW_QUOTE_SCOPE, null);
}

/**
 * 02 모델 준비 (F1-01, F1-06, 와이어프레임 v1.1 QuoteNewEmpty · QuoteNewEmptyBack · QuoteNewDrag · QuoteNewCondPreview).
 * 이 탭에 적어 둔 첫 화면 기록은 브라우저에서만 읽는다. 서버 · 첫 그리기는 제목 줄만 두어 서버에서 그린 화면과 같게 한다 (4차 QA 4번)
 */
export function QuoteStart() {
  const client = useSyncExternalStore(subscribeNever, onClient, onServer);
  if (!client) return <StartFrame />;
  return <QuoteStartClient />;
}

/** 제목 줄만 있는 틀. 아래 status 글이 있으면 함께 둔다 */
function StartFrame({ status }: Readonly<{ status?: string }>) {
  return (
    <div className="grid gap-6 pt-6 pb-8 md:pt-10 md:pb-10 lg:pt-6">
      <StartHeading />
      {status && (
        <output className="block py-12 text-body text-muted-foreground">
          {status}
        </output>
      )}
    </div>
  );
}

/**
 * 새로고침이면 적어 둔 말로 만들기 · 확정한 모델을 되살리고, 다른 화면에서 돌아왔으면 지우고 처음부터 시작한다
 * (올린 파일 · 쓰던 글이 처음부터인 것과 같게, FreshOnReturn). 처음 그릴 때 한 번만 정한다
 */
function QuoteStartClient() {
  const [saved] = useState(
    () =>
      readStartReload() &&
      (readGenRecord(NEW_QUOTE_SCOPE) !== null ||
        readMadeModel(NEW_QUOTE_SCOPE) !== null),
  );
  useEffect(() => {
    if (!saved) clearStartRecords();
  }, [saved]);
  // 이 화면에서 새로고침하면 다음에 열 때 되살린다(다른 화면으로 옮길 때는 표시하지 않는다)
  useEffect(() => {
    const mark = () => markStartReload();
    window.addEventListener('pagehide', mark);
    return () => window.removeEventListener('pagehide', mark);
  }, []);
  if (!saved) return <QuoteStartBody />;
  return <QuoteStartRestored />;
}

function QuoteStartRestored() {
  const restore = useGenRestore(NEW_QUOTE_SCOPE);
  const [made] = useState(() => readMadeModel(NEW_QUOTE_SCOPE));
  if (!restore.ready)
    return <StartFrame status="만들던 모양을 불러오는 중이에요" />;
  return <QuoteStartBody restore={restore.value} initialMade={made} />;
}

/** 넓은 화면은 단계 표시를 제목 오른쪽, 좁으면 위. 읽는 순서는 단계 표시 → 본문 (14 접근성 규칙 1) */
function StartHeading() {
  return (
    <div className="flex flex-col gap-3 xl:flex-row-reverse xl:items-center xl:justify-between xl:gap-8">
      <QuoteSteps current="upload" className="py-0" />
      {/* 두 길(파일 · 대화)은 아래 두 칸이 보여 제목은 짧게 묻는다. 비회원도 같다 (S15P31D110-370) */}
      {/* 흰 글자가 두 칸보다 튀지 않게 살짝 낮춘다 (S15P31D110-370) */}
      <h1 className="text-page text-foreground">무엇을 만들까요?</h1>
    </div>
  );
}

/** 처음부터 있는 상태 영역의 문구 */
function startStatusText(busy: boolean, creating: boolean) {
  if (busy) return '파일을 올리는 중이에요';
  return creating ? '견적을 만드는 중이에요' : '';
}

/** 넓은 화면 두 칸 높이. 이어 할 견적 줄이 있으면 그만큼, 펼쳤으면 카드 한 줄만큼 더 줄인다 */
function boardHeightClass(returning: boolean, recentOpen: boolean) {
  if (!returning) return 'lg:h-[clamp(32rem,calc(100dvh-12rem),48rem)]';
  return recentOpen
    ? 'lg:h-[clamp(32rem,calc(100dvh-24rem),48rem)]'
    : 'lg:h-[clamp(32rem,calc(100dvh-17rem),48rem)]';
}

type ModelUploads = ReturnType<typeof useModelUploads>;
type GenFlow = StartGen['flow'];
type SetState<T> = Dispatch<SetStateAction<T>>;
/** 빼기 확인 창: 말로 만드는 칩('gen') · 확정한 모델('made') */
type Removing = 'gen' | 'made' | null;

/** 확정한 모델 칩 수 (견적 품목 수 · 다 올린 수에 함께 센다) */
function madeCount(made: MadeModel | null) {
  return made ? 1 : 0;
}

/** 이어 할 견적이 있는 다시 온 고객인지 */
function hasRecentQuotes<T extends { quotes: readonly unknown[] }>(
  recent: T | null,
): recent is T {
  return recent !== null && recent.quotes.length > 0;
}

/** 색 · 조건 글로 읽은 해석을 아직 들지 않았으면 그 해석 번호와 들 말풍선 */
function heldConditionNotes(
  state: TextToModelStep,
  heldId: string | null,
): { id: string; notes: Note[] } | null {
  if (
    state.step !== 'reply' ||
    !isConditionText(state.interpretation) ||
    heldId === state.interpretation.interpretationId
  )
    return null;
  const { interpretationId } = state.interpretation;
  // 덧붙여 다시 해석한 글이면 보낸 차례대로 말풍선을 나눠 든다
  const notes = sentTexts(state.text, state.parts).map((text, index) => ({
    key: `${interpretationId}:${index}`,
    text,
  }));
  return { id: interpretationId, notes };
}

/** 칩 줄 항목. 확정한 모델이 있으면 올린 파일 뒤에 그 칩을 둔다 */
function startChipItems(
  items: UploadItem[],
  made: MadeModel | null,
): UploadItem[] {
  if (!made) return items;
  const madeChip: UploadItem = {
    key: MADE_KEY,
    name: `${made.name}.stl`,
    sizeBytes: 0,
    status: 'done',
    progress: 1,
    fileId: made.fileId,
    message: null,
  };
  return [...items, madeChip];
}

/** 미리보기 칸에 말로 만드는 모델을 보이는지: 그 칩을 골랐거나 다른 칩이 없다 */
function showsGen(genChip: boolean, pickedKey: string | null, count: number) {
  return genChip && (pickedKey === GEN_KEY || count === 0);
}

/** 미리보기 칸에 그릴 칩. 고르지 않았거나 고른 칩이 없어지면 마지막 칩 */
function pickShownChip(items: UploadItem[], pickedKey: string | null) {
  return items.find((item) => item.key === pickedKey) ?? items.at(-1) ?? null;
}

/** 말로 만들기 작업이 만드는 중인지와 칩 배지 상태 */
function genProgress(flow: GenFlow, genChip: boolean, genName: string) {
  const genJob = flow.state.step === 'job' ? flow.tracked.job : null;
  const genPhase = genJob ? jobPhase(genJob) : null;
  // 만드는 동안은 입력창을 잠근다 (다 만든 뒤 말로 고친다)
  const making = genPhase === 'queued' || genPhase === 'running';
  const state = genChip
    ? genStatus(flow.state, genJob, flow.versions, genName)
    : null;
  return { making, state };
}

/** 읽는 중 · 접수 중 · 만드는 중 · 확정하는 중에는 말로 만드는 칩을 빼지 않는다 */
function genRemoveLocked(flow: GenFlow, making: boolean, accepting: boolean) {
  return (
    flow.state.step === 'interpreting' || flow.creating || making || accepting
  );
}

/** 확인 카드 · 되물음을 본 뒤인지 */
function asksMore(state: TextToModelStep) {
  return (
    state.step === 'confirm' ||
    (state.step === 'reply' &&
      state.interpretation.kind === 'NEEDS_CLARIFICATION')
  );
}

/** 입력창 안 글 */
function composerPlaceholder(
  guestLocked: boolean,
  state: TextToModelStep,
  versionCount: number,
) {
  if (guestLocked) return GUEST_PLACEHOLDER;
  // 확인 카드 · 되물음을 본 뒤에는 더 바꿀 점을 적는다 (처음 글에 덧붙여 다시 읽는다)
  if (asksMore(state)) return MORE_PLACEHOLDER;
  if (versionCount > 0) return EDIT_PLACEHOLDER;
  return ASSISTANT_COMPOSER.placeholder;
}

/** 회원 고객 글은 말로 만들기(500자까지)로 간다 */
function composerMaxLength(member: boolean) {
  return member ? MAX_MODEL_TEXT : MAX_INTERPRET_TEXT;
}

/** 다음 할 일 줄의 진행 문구 */
function creatingText(busy: boolean) {
  return busy ? '파일을 올리는 중이에요' : '견적을 만드는 중이에요';
}

/** 빼기 확인 창에 보일 이름 */
function removeConfirmName(
  removing: Removing,
  made: MadeModel | null,
  genName: string,
) {
  if (removing === 'made' && made) return made.name;
  return genName;
}

/** 고른 파일의 원본 단위. 말로 만드는 칩을 보거나 고른 칩이 없으면 두지 않는다 */
function shownUnit(
  uploads: ModelUploads,
  shownChip: UploadItem | null,
  genView: boolean,
) {
  if (genView || !shownChip) return undefined;
  return uploads.unitOf(shownChip.key);
}

/** 고른 칩의 원본 단위를 바꾼다 */
function changeShownUnit(
  uploads: ModelUploads,
  shownChip: UploadItem | null,
  value: LengthUnit,
) {
  if (shownChip) uploads.setUnit(shownChip.key, value);
}

/** 칩 이름 바꾸기. 확정한 모델은 이 탭 기록도 바꾼다 */
function renameStartChip(
  key: string,
  name: string,
  setMade: SetState<MadeModel | null>,
  uploads: ModelUploads,
) {
  if (key === MADE_KEY)
    setMade((prev) => prev && { ...prev, name: nameStem(name) });
  else uploads.rename(key, name);
}

/** 확정한 모델 미리보기. 새로고침 뒤 모양을 다시 읽는 동안 · 읽지 못했으면 문구만 둔다 */
function madeStage(
  madeVersion: ModelVersion | null,
  madeFailed: boolean,
): ReactNode {
  if (madeVersion)
    return (
      <GenResultStage
        versions={[madeVersion]}
        selected={0}
        renderViewer={renderJobViewer}
      />
    );
  return (
    <output className="grid flex-1 place-content-center text-label text-muted-foreground">
      {madeFailed ? '모양을 불러오지 못했어요' : '모양을 불러오는 중이에요'}
    </output>
  );
}

/** 미리보기 칸 내용. 그릴 칩이 없으면 null */
function prepStageContent({
  genView,
  shownChip,
  flow,
  madeVersion,
  madeFailed,
  uploads,
}: Readonly<{
  genView: boolean;
  shownChip: UploadItem | null;
  flow: GenFlow;
  madeVersion: ModelVersion | null;
  madeFailed: boolean;
  uploads: ModelUploads;
}>): ReactNode {
  if (genView) return <GenStage flow={flow} />;
  if (shownChip?.key === MADE_KEY) return madeStage(madeVersion, madeFailed);
  if (!shownChip) return null;
  return (
    <UploadStage
      item={shownChip}
      file={uploads.fileOf(shownChip.key)}
      unit={uploads.unitOf(shownChip.key)}
      onRetry={uploads.retry}
    />
  );
}

/** AI 대화 칸 덮개. 덮을 일이 없으면 null */
function chatOverlay({
  guestLocked,
  genLimited,
  genBlocked,
  genName,
  onViewGen,
}: Readonly<{
  guestLocked: boolean;
  genLimited: boolean;
  genBlocked: boolean;
  genName: string;
  onViewGen: () => void;
}>): ReactNode {
  // 비회원은 파일을 올리기 전에 AI 대화 칸 전체를 어둡게 덮고 로그인으로 보낸다 (S15P31D110-370)
  if (guestLocked)
    return (
      <>
        <p className="text-body font-semibold">
          대화로 만들려면 로그인해주세요
        </p>
        <Link
          href={loginHref('/quote/new')}
          className={buttonVariants({ variant: 'secondary' })}
        >
          로그인
        </Link>
      </>
    );
  // 확정한 모델이 있으면 같은 덮개로 대화 칸을 잠근다(1개 제한, 3차 QA 3번)
  if (genLimited)
    return (
      <div className="grid gap-1.5">
        <p className="text-body font-semibold">
          자연어로 만든 모델은 견적당 1개씩 가능해요
        </p>
        <p className="text-label text-muted-foreground">
          자연어로 모델을 다시 만들려면 확정한 모델을 삭제해주세요
        </p>
      </div>
    );
  // 확정하지 않은 말로 만드는 모델이 있는데 다른 칩을 보는 동안은 대화 칸 전체를 덮고, 그 칩으로 돌아가는 버튼을 둔다.
  // 입력창만 잠그고 작은 안내를 두면 막힌 것이 잘 보이지 않았다 (4차 QA 2번)
  if (genBlocked) return <GenSwitchOverlay name={genName} onView={onViewGen} />;
  return null;
}

/**
 * 견적 만들기 상태와 만들기. 고른 파일을 이때 올리고(올리지 못하면 멈춰 그 칩에 알린다), 올린 파일과 확정한 모델로 견적을 만든다
 */
function useCreateQuote({
  uploads,
  made,
  router,
}: Readonly<{
  uploads: ModelUploads;
  made: MadeModel | null;
  router: ReturnType<typeof useRouter>;
}>) {
  const [creating, startCreating] = useTransition();
  const [createError, setCreateError] = useState<string | null>(null);
  const createInFlight = useRef(false);

  const create = () => {
    if (createInFlight.current) return;
    createInFlight.current = true;
    startCreating(async () => {
      try {
        const uploaded = await uploads.uploadSelected();
        if (!uploaded) return;
        const ready = uploaded.map((item) => item.fileId);
        if (made) ready.push(made.fileId);
        // 첫 화면 글(조건 글 · 남은 입력)은 요청 글로 보내지 않는다. 제작 조건은 화면에서 고르고, 이 글은 아무도 읽지 않으면서
        // 서버 키워드 검사로 고객이 모르는 운영자 확인을 만들었다 (2026-11-19 사용자 결정)
        const quote = await createQuote({
          items: ready.map((fileId) => ({ fileId })),
        });
        // 확정한 모델을 이 견적에 옮겨 적는다(1개 제한 · 분석 전 미리보기). 첫 화면 기록은 지운다
        if (made) {
          writeMadeFile(quote.quoteNo, made.fileId);
          writeMadeModel(quote.quoteNo, made);
        }
        clearStartRecords();
        router.push(quoteEditPath(quote.quoteNo));
      } catch (error) {
        setCreateError(createQuoteErrorMessage(error));
      } finally {
        createInFlight.current = false;
      }
    });
  };

  return { creating, createError, setCreateError, create };
}

/** 확정한 모델은 이 탭에 적는다. 새로고침 뒤에는 그 모양(작업 결과)을 다시 읽어 미리보기로 보인다 */
function useMadeSync({
  made,
  madeVersion,
  setMadeVersion,
  setMadeFailed,
}: Readonly<{
  made: MadeModel | null;
  madeVersion: ModelVersion | null;
  setMadeVersion: SetState<ModelVersion | null>;
  setMadeFailed: SetState<boolean>;
}>) {
  useEffect(() => {
    writeMadeModel(NEW_QUOTE_SCOPE, made);
  }, [made]);
  const madeJobId = made?.jobId ?? null;
  const madeLoaded = madeVersion?.job.jobId === madeJobId;
  useEffect(() => {
    if (!madeJobId || madeLoaded) return;
    let live = true;
    fetchModelJob(madeJobId)
      .then((job) => {
        if (!live) return;
        if (hasResult(job)) setMadeVersion({ job, base: null });
        else setMadeFailed(true);
      })
      // 읽지 못하면 미리보기 없이 칩만 둔다(견적에는 그대로 넣는다)
      .catch(() => {
        if (live) setMadeFailed(true);
      });
    return () => {
      live = false;
    };
  }, [madeJobId, madeLoaded, setMadeVersion, setMadeFailed]);
}

/** '제작 조건 고르기' · 파일 추가 · 칩 빼기 */
function useStartChipActions({
  genChip,
  flash,
  uploads,
  create,
  setCreateError,
  setRemovingGen,
}: Readonly<{
  genChip: boolean;
  flash: ReturnType<typeof useFlashNotice>;
  uploads: ModelUploads;
  create: () => void;
  setCreateError: SetState<string | null>;
  setRemovingGen: SetState<Removing>;
}>) {
  // '제작 조건 고르기': 파일을 다 골라도 바로 넘어가지 않는다. 더 고르거나 빼고, 미리보기 · 단위를 확인한 뒤 누른다 (S15P31D110-344, 4차 QA 9번)
  const next = () => {
    // 확정하지 않은 말로 만들기가 있으면 넘어가지 않는다 (2차 QA 묶음 ④ 7번)
    if (genChip) {
      flash.show(GEN_CONFIRM_TEXT);
      return;
    }
    // 올린 파일(fileIds)과 확정한 모델로만 만든다. 올리지 못한 파일은 견적에 넣지 않고 그대로 두어, 만들기가 실패해도 다시 시도할 수 있다
    setCreateError(null);
    create();
  };
  const addFiles = (files: File[]) => {
    setCreateError(null);
    uploads.add(files);
  };
  const removeChip = (key: string) => {
    setCreateError(null);
    if (key === MADE_KEY) setRemovingGen('made');
    else uploads.remove([key]);
  };
  return { next, addFiles, removeChip };
}

/** 입력창 글 보내기. 회원 글은 파일이 있어도 말로 만들기로 읽고 그 칩을 고른다(2차 QA 30번). 회원 고객이 아니면 조건 글로 들고 있다 */
function useStartSend({
  genBlocked,
  member,
  flow,
  noteKeyRef,
  setDraft,
  setTab,
  setPickedKey,
  setNotes,
}: Readonly<{
  genBlocked: boolean;
  member: boolean;
  flow: GenFlow;
  noteKeyRef: RefObject<number>;
  setDraft: SetState<string>;
  setTab: SetState<AssistantTab>;
  setPickedKey: SetState<string | null>;
  setNotes: SetState<Note[]>;
}>) {
  return (text: string) => {
    if (genBlocked) return;
    setDraft('');
    setTab('chat');
    if (member) {
      setPickedKey(GEN_KEY);
      // 읽지 못하면(해석 실패 · 보낼 수 없음) 보낸 글을 입력창에 되돌려 고쳐 다시 보낼 수 있게 한다. 그사이 쓴 글은 뒤에 둔다 (S15P31D110-344)
      void flow.send(text).then((sent) => {
        if (!sent) {
          setDraft((current) => (current ? `${text}\n${current}` : text));
        }
      });
      return;
    }
    noteKeyRef.current += 1;
    const key = `note-${noteKeyRef.current}`;
    setNotes((prev) => [...prev, { key, text }]);
  };
}

/** 말로 만드는 칩 · 확정한 모델 빼기 (확인 창 열기 · 확인 · 닫기) */
function useGenRemoval({
  flow,
  pickedKey,
  removingGen,
  startingOver,
  composerRef,
  setPickedKey,
  setGenCustomName,
  setMade,
  setMadeVersion,
  setRemovingGen,
  setStartingOver,
}: Readonly<{
  flow: GenFlow;
  pickedKey: string | null;
  removingGen: Removing;
  startingOver: boolean;
  composerRef: RefObject<HTMLTextAreaElement | null>;
  setPickedKey: SetState<string | null>;
  setGenCustomName: SetState<string | null>;
  setMade: SetState<MadeModel | null>;
  setMadeVersion: SetState<ModelVersion | null>;
  setRemovingGen: SetState<Removing>;
  setStartingOver: SetState<boolean>;
}>) {
  // 말로 만드는 칩 빼기: 처음으로 돌린다(작업 기록도 지운다)
  const removeGen = () => {
    flow.reset();
    setGenCustomName(null);
    if (pickedKey === GEN_KEY) setPickedKey(null);
  };
  // 칩의 ✕: 접수 전(확인 카드 · 되물음)이면 서버에 남는 것이 없어 묻지 않고, 접수했거나 다 만든 모양이 있으면 묻는다
  const askRemoveGen = () => {
    if (flow.jobEntry === undefined && flow.versions.length === 0) removeGen();
    else setRemovingGen('gen');
  };
  const removeMade = () => {
    setMade(null);
    setMadeVersion(null);
    if (pickedKey === MADE_KEY) setPickedKey(null);
  };
  const removeGenOrStartOver = () => {
    removeGen();
    // '새로운 모델 만들기': 모양만 빼고 입력창에서 새 글을 받는다 (S15P31D110-369)
    if (startingOver) {
      setPickedKey(GEN_KEY);
      requestAnimationFrame(() => composerRef.current?.focus());
    }
  };
  const closeRemove = () => {
    setRemovingGen(null);
    setStartingOver(false);
  };
  const confirmRemove = () => {
    if (removingGen === 'made') removeMade();
    else removeGenOrStartOver();
    closeRemove();
  };
  const onRemoveOpenChange = (open: boolean) => {
    if (open) return;
    closeRemove();
  };
  return { askRemoveGen, confirmRemove, onRemoveOpenChange };
}

/**
 * 왼쪽에서 파일을 올리고, 오른쪽 AI 대화 아래 입력창에 모양 · 조건을 적는다.
 * 회원이 쓴 글은 파일을 올렸어도 말로 만들기(P2-06)로 읽는다(2차 QA 30번). 글을 보내면 칩 줄에 말로 만드는 칩이 생기고 미리보기에 그 모델을 보인다.
 * 견적은 '제작 조건 고르기'를 누를 때 처음 만든다(4차 QA 4번). 그 전까지 말로 만들기는 이 화면에서 끝까지 한다:
 * 확인 카드 → '이대로 만들기'로 접수 → 만드는 중 → 다 만든 모양을 말로 고치기(수정 N) → '이 모양으로 진행'으로 확정.
 * 확정한 모양은 내 모델 파일로 등록해(accept) 올린 파일처럼 칩으로 둔다. 말로 만들기는 견적 하나에 1개다(2차 QA 묶음 ④ 5번).
 * 작업 번호 · 확정한 모델은 이 탭에 적어 새로고침해도 이어 본다(견적에 넣지 않은 올린 파일은 전처럼 다시 올린다).
 * '제작 조건 고르기'는 확정하지 않은 말로 만들기가 있으면 잠깐 안내만 띄우고, 없으면 올린 파일과 확정한 모델로 견적을 만들어 제작 조건으로 간다.
 * 파일을 올리는 중에 쓴 글과 색 · 조건 글은 들고 있다가 견적을 만들 때 요청 글로 넘긴다 (docs/screens.md 5장 37번).
 * 말로 만들기는 회원 고객만 쓴다. 비회원은 글을 조건 글로 들고 있고 로그인을 안내한다.
 * 다시 온 고객(최근 견적이 있음)에게는 제목 아래에 이어 할 견적을 접은 한 줄로 둔다(AI 대화 탭은 새로 만들기만). 불러오는 동안은 인사를 비워 둔다
 */
function QuoteStartBody({
  restore,
  initialMade = null,
}: Readonly<{ restore?: GenRestore; initialMade?: MadeModel | null }>) {
  const router = useRouter();
  const { status, user } = useSession();
  // 말로 만들기 작업 API는 회원 고객만 쓴다 (docs/api.md 14장)
  const member = status === 'authenticated' && user?.role === 'CUSTOMER';
  // 비회원은 말로 만들기를 쓸 수 없어 처음부터 파일 · 조건 글만 안내하고 로그인을 권한다 (S15P31D110-344).
  // 세션을 확인하는 동안은 회원처럼 둔다(다시 온 회원 화면이 깜빡이지 않게)
  const guest = status === 'guest';
  const recent = useRecentQuotes(member ? user.publicId : null);
  // 확정한 말로 만든 모델 (이 탭에 적어 새로고침해도 칩으로 되살린다)
  const [made, setMade] = useState<MadeModel | null>(initialMade);
  const [madeVersion, setMadeVersion] = useState<ModelVersion | null>(null);
  // 새로고침 뒤 확정한 모양(작업 결과)을 읽지 못했다. 칩은 그대로 두고 견적에도 넣는다
  const [madeFailed, setMadeFailed] = useState(false);
  // 고른 파일은 파일마다 원본 단위를 확인한 뒤 '제작 조건 고르기'에서 올린다 (4차 QA 9번)
  const uploads = useModelUploads({
    maxFiles: MAX_QUOTE_ITEMS - madeCount(made),
  });
  const { creating, createError, setCreateError, create } = useCreateQuote({
    uploads,
    made,
    router,
  });
  const [tab, setTab] = useState<AssistantTab>('chat');
  // 이어 할 견적을 펼친 동안은 넓은 화면 두 칸 높이를 펼친 목록만큼 더 줄인다(아래 '파일 선택' · 입력창이 첫 화면에 남게)
  const [recentOpen, setRecentOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [notes, setNotes] = useState<Note[]>([]);
  const noteKey = useRef(0);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  // 미리보기 칸에 그릴 칩: 올린 파일 키 · 말로 만드는 칩(GEN_KEY) · 확정한 모델(MADE_KEY). 고르지 않았거나 고른 칩이 없어지면 마지막 칩
  const [pickedKey, setPickedKey] = useState<string | null>(
    restore === undefined ? null : GEN_KEY,
  );
  // '제작 조건 고르기'를 눌렀는데 확정하지 않은 말로 만들기가 있으면 잠깐 띄우는 안내
  const flash = useFlashNotice();
  // 빼기 확인 창: 말로 만드는 칩('gen') · 확정한 모델('made'). '새로운 모델 만들기'로 열었으면 startOver
  const [removingGen, setRemovingGen] = useState<'gen' | 'made' | null>(null);
  const [startingOver, setStartingOver] = useState(false);
  // 확정 전 말로 만드는 칩에 고객이 붙인 이름 (4차 QA 8번). 확정할 때 그 이름으로 등록한다
  const [genCustomName, setGenCustomName] = useState<string | null>(null);
  const gen = useStartGen({
    restore,
    customName: genCustomName,
    onAccepted: (model, version) => {
      setGenCustomName(null);
      setMade(model);
      setMadeVersion(version);
      setPickedKey(MADE_KEY);
    },
  });
  const flow = gen.flow;
  // 색 · 조건 글이면 조건 글로 들고 있다 (해석마다 한 번, 렌더 중 상태 맞추기)
  const [heldId, setHeldId] = useState<string | null>(null);
  const held = heldConditionNotes(flow.state, heldId);
  if (held) {
    setHeldId(held.id);
    setNotes((prev) => [...prev, ...held.notes]);
  }

  // 확정한 모델은 이 탭에 적는다. 새로고침 뒤에는 그 모양(작업 결과)을 다시 읽어 미리보기로 보인다
  useMadeSync({ made, madeVersion, setMadeVersion, setMadeFailed });

  const { busy, problemCount, fileIds } = uploads;
  // 확정을 기다리는 말로 만들기가 있으면 칩 줄 끝에 말로 만드는 칩을 둔다(파일이 없으면 그 칩만). 빼면 처음으로 돌아간다.
  // 색 · 조건 · 거절 답만 있으면 만들 모델이 없어 칩을 두지 않는다
  const genChip = genPending(flow.state, flow.versions.length);
  const chipItems = startChipItems(uploads.items, made);
  const genView = showsGen(genChip, pickedKey, chipItems.length);
  const shownChip = pickShownChip(chipItems, pickedKey);
  const genName = genCustomName ?? genChipName(flow.state, flow.versions);
  const { making: genMaking, state: genState } = genProgress(
    flow,
    genChip,
    genName,
  );
  // 그 모델과 결과 카드가 보이는 동안은 '다 만들었어요' 알림을 띄우지 않는다
  const done = useDoneNotice({ versions: flow.versions, viewing: genView });
  // 말로 만든 모델은 1개다: 확정한 모델이 있고 확정을 기다리는 것이 없으면 대화를 덮는다(3차 QA 3번)
  const genLimited = made !== null && !genChip;
  // 확정을 기다리는 말로 만들기가 있는데 다른 칩을 골랐으면 대화를 막는다(올린 파일을 말로 고치지 않고, 새로 만들기는 1개까지, 2차 QA 묶음 ④ 5번)
  const genBlocked =
    genSendTarget({ made: genChip, genSelected: genView }) === 'blocked';

  const { next, addFiles, removeChip } = useStartChipActions({
    genChip,
    flash,
    uploads,
    create,
    setCreateError,
    setRemovingGen,
  });

  // 파일을 올리는 동안에는 파일 · 글을 더 받지 않는다
  const locked = creating || busy;
  const chipsLocked = locked || gen.accept.accepting;
  const send = useStartSend({
    genBlocked,
    member,
    flow,
    noteKeyRef: noteKey,
    setDraft,
    setTab,
    setPickedKey,
    setNotes,
  });
  const { askRemoveGen, confirmRemove, onRemoveOpenChange } = useGenRemoval({
    flow,
    pickedKey,
    removingGen,
    startingOver,
    composerRef,
    setPickedKey,
    setGenCustomName,
    setMade,
    setMadeVersion,
    setRemovingGen,
    setStartingOver,
  });
  const viewGen = () => setPickedKey(GEN_KEY);

  const returning = hasRecentQuotes(recent);
  // 비회원은 파일 업로드 여부와 관계없이 로그인한 뒤 대화를 쓸 수 있다.
  const guestLocked = guest;
  const hasProgress = chipItems.length > 0 || creating || createError !== null;
  const talking = notes.length > 0 || flow.state.step !== 'idle';
  const placeholder = composerPlaceholder(
    guestLocked,
    flow.state,
    flow.versions.length,
  );

  const overlay = chatOverlay({
    guestLocked,
    genLimited,
    genBlocked,
    genName,
    onViewGen: viewGen,
  });

  const stage = prepStageContent({
    genView,
    shownChip,
    flow,
    madeVersion,
    madeFailed,
    uploads,
  });

  return (
    // 위 여백은 제작 조건 화면과 같게 두어 단계 표시가 화면을 넘어가도 같은 자리에 있다 (S15P31D110-380)
    <div className="grid gap-6 pt-6 pb-8 md:pt-10 md:pb-10 lg:pt-6">
      <StartHeading />

      {/* 처음부터 있는 상태 영역이어야 화면 읽기 프로그램이 바뀐 문구를 읽는다 */}
      <output className="sr-only">{startStatusText(busy, creating)}</output>

      {/* 다시 온 고객의 이어 할 견적은 제목 아래 접은 한 줄. AI 대화 탭은 새로 만들기만 둔다 (S15P31D110-344) */}
      {returning && (
        <RecentQuotes
          {...recent}
          open={recentOpen}
          onOpenChange={setRecentOpen}
        />
      )}

      {/* 넓은 화면은 두 칸 높이를 화면에 맞추고, 대화는 칸 안에서 스크롤한다(입력창이 늘 보이게). 이어 할 견적 줄이 있으면 그만큼 줄인다
          (펼친 목록은 옆으로 미는 카드 한 줄이라 그 높이만큼 더) */}
      <div
        className={cn(
          'grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,28.75rem)]',
          boardHeightClass(returning, recentOpen),
        )}
      >
        <ModelDropZone
          // 고른 파일의 원본 단위. 확정한 모델 칩은 올린 파일이 아니라 단위 칸을 두지 않는다 (4차 QA 9번)
          unit={shownUnit(uploads, shownChip, genView)}
          unitDisabled={shownChip?.status !== 'selected'}
          onUnitChange={(value) => {
            changeShownUnit(uploads, shownChip, value);
          }}
          onFiles={addFiles}
          disabled={locked}
          textToModel={!guest}
          stage={
            stage && (
              <PrepStage
                notice={
                  <GenDoneNotice
                    name={genName}
                    versions={flow.versions}
                    index={done.notice}
                    onView={viewGen}
                    onDismiss={done.dismiss}
                  />
                }
              >
                {stage}
              </PrepStage>
            )
          }
          // 칩 줄 끝 '파일 추가'는 칩 수와 상관없이 머리 줄 오른쪽 끝에 고정된다(ModelDropZone, S15P31D110-370)
          tray={
            (chipItems.length > 0 || genChip) && (
              <StartChipTray
                items={chipItems}
                genView={genView}
                shownChip={shownChip}
                onSelect={setPickedKey}
                onRemove={removeChip}
                // 이름 바꾸기: 서버에 저장한 뒤 칩 이름을 바꾼다. 확정한 모델은 이 탭 기록도 바꾼다 (4차 QA 8번)
                onRenamed={(key, name) => {
                  renameStartChip(key, name, setMade, uploads);
                }}
                disabled={chipsLocked}
                genChip={genChip}
                genName={genName}
                genState={genState}
                genDot={done.unseen !== null}
                onSelectGen={viewGen}
                // 읽는 중 · 접수 중 · 만드는 중 · 확정하는 중에는 빼지 않는다(만드는 동안은 대화의 '그만 만들기')
                genLocked={genRemoveLocked(
                  flow,
                  genMaking,
                  gen.accept.accepting,
                )}
                onRemoveGen={askRemoveGen}
                onRenameGen={setGenCustomName}
              />
            )
          }
          // 다음 할 일 줄은 아래 형식 · 단위 줄과 같은 높이로 둔다 (S15P31D110-370)
          footerClassName="min-h-14 content-center py-1.5"
          // 좁은 화면은 입력창이 두 칸 아래에 있어 첫 화면의 '말로 만들기'로 AI 대화 탭 입력창에 바로 간다
          onTextToModel={() => {
            setTab('chat');
            const input = composerRef.current;
            input?.focus({ preventScroll: true });
            // 입력창을 화면 가운데로(위 대화가 함께 보이게). jsdom처럼 없으면 건너뛴다
            input?.scrollIntoView?.({ block: 'center' });
          }}
        >
          {hasProgress && (
            <UploadNextStep
              notice={flash.text}
              creating={creating}
              creatingText={creatingText(busy)}
              createError={createError}
              busy={busy}
              doneCount={fileIds.length + madeCount(made)}
              selectedCount={uploads.selectedCount}
              problemCount={problemCount}
              onNext={next}
              onRetryCreate={next}
            />
          )}
        </ModelDropZone>

        <AssistantPanel
          singleTab="chat"
          tab={tab}
          onTabChange={setTab}
          composerRef={composerRef}
          overlay={overlay}
          chat={
            <StartChat
              recentLoaded={recent !== null}
              guest={guest}
              talking={talking}
              notes={notes}
              flow={flow}
              accept={gen.accept}
              onStartOver={() => {
                setStartingOver(true);
                setRemovingGen('gen');
              }}
            />
          }
          conditions={null}
          composer={
            <ChatComposer
              {...ASSISTANT_COMPOSER}
              placeholder={placeholder}
              value={draft}
              onValueChange={setDraft}
              onSend={send}
              inputRef={composerRef}
              disabled={
                locked ||
                guestLocked ||
                genLimited ||
                genBlocked ||
                genMaking ||
                flow.creating ||
                gen.accept.accepting
              }
              sending={flow.state.step === 'interpreting'}
              // 회원 고객 글은 말로 만들기(500자까지)로 간다
              maxLength={composerMaxLength(member)}
            />
          }
        />
      </div>

      <GenRemoveConfirm
        name={removeConfirmName(removingGen, made, genName)}
        open={removingGen !== null}
        onOpenChange={onRemoveOpenChange}
        onConfirm={confirmRemove}
      />
    </div>
  );
}

/** 칩 줄: 올린 파일 · 확정한 모델 칩 끝에 확정을 기다리는 말로 만드는 칩을 둔다 */
function StartChipTray({
  items,
  genView,
  shownChip,
  onSelect,
  onRemove,
  onRenamed,
  disabled,
  genChip,
  genName,
  genState,
  genDot,
  onSelectGen,
  genLocked,
  onRemoveGen,
  onRenameGen,
}: Readonly<{
  items: UploadItem[];
  genView: boolean;
  shownChip: UploadItem | null;
  onSelect: (key: string) => void;
  onRemove: (key: string) => void;
  onRenamed: (key: string, name: string) => void;
  disabled: boolean;
  genChip: boolean;
  genName: string;
  genState: GenStatus | null;
  genDot: boolean;
  onSelectGen: () => void;
  genLocked: boolean;
  onRemoveGen: () => void;
  onRenameGen: (stem: string) => void;
}>) {
  return (
    <UploadChips
      items={items}
      selectedKey={genView ? null : (shownChip?.key ?? null)}
      onSelect={onSelect}
      onRemove={onRemove}
      onRenamed={onRenamed}
      disabled={disabled}
      after={
        genChip && (
          <GenUploadChip
            name={genName}
            badge={genState?.badge ?? null}
            dot={genDot}
            selected={genView}
            onSelect={onSelectGen}
            onRemove={genLocked ? undefined : onRemoveGen}
            onRename={async (stem) => onRenameGen(stem)}
            disabled={disabled}
          />
        )
      }
    />
  );
}

/** AI 대화 탭 내용: 인사 · 들고 있는 조건 글 · 말로 만들기 대화 */
function StartChat({
  recentLoaded,
  guest,
  talking,
  notes,
  flow,
  accept,
  onStartOver,
}: Readonly<{
  recentLoaded: boolean;
  guest: boolean;
  talking: boolean;
  notes: Note[];
  flow: GenFlow;
  accept: StartGen['accept'];
  onStartOver: () => void;
}>) {
  return (
    <>
      {/* 인사는 대화 칸 가운데에 입력창 안 글과 같은 흐린 글로 두고, 글을 보내 대화가 시작되면 없앤다 (S15P31D110-370) */}
      {recentLoaded && !talking && (
        <div className="grid flex-1 place-content-center px-6 py-4 text-center break-keep text-muted-foreground">
          {!guest && <Greeting />}
        </div>
      )}
      {/* 알림 영역(role="log")은 처음부터 두어야 새 글을 읽는다. 대화 전에는 높이 없이 둔다 */}
      <ChatLog
        label="AI 대화"
        scrollKey={
          talking
            ? `${notes.length}:${flow.state.step}:${flow.versions.length}`
            : 0
        }
        className={cn('px-4', talking && 'flex-1')}
      >
        {notes.map((note) => (
          <ChatBubble key={note.key}>{note.text}</ChatBubble>
        ))}
        {notes.length > 0 && <HeldNotesReply />}
        <GenChat
          flow={flow}
          heldConditions
          // 확정('이 모양으로 진행')은 결과 카드에 둔다. 확정하면 견적에 넣지 않고 칩으로 들고 있다 (4차 QA 4번)
          proceed={{
            proceed: (jobId) => void accept.proceed(jobId),
            accepting: accept.accepting,
            error: accept.error,
          }}
          onStartOver={onStartOver}
        />
      </ChatLog>
      {/* 예시 칩은 두지 않는다 (2차 QA 31번) */}
    </>
  );
}

/**
 * 모델 준비 미리보기 칸. 말로 만드는 동안 다른 칩을 보다가 다 만들면 왼쪽 아래에 '다 만들었어요' 알림을 겹쳐 둔다.
 * 화면 읽기가 알림을 읽도록 알림 칸은 늘 그려 둔다 (docs/screens.md 5장 43번)
 */
function PrepStage({
  notice,
  children,
}: Readonly<{ notice: ReactNode; children: ReactNode }>) {
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {children}
      <div className="pointer-events-none absolute inset-x-3 bottom-3 z-10 flex [&_section]:pointer-events-auto">
        {notice}
      </div>
    </div>
  );
}

/**
 * AI 대화 탭 인사 (와이어프레임 v1.1 QuoteNewEmpty). 다시 온 고객도 같다: 이어 할 견적은 제목 아래 줄에 있어 여기서 다시 말하지 않는다 (S15P31D110-344).
 * 대화 칸 가운데 흐린 글로 두고 대화가 시작되면 없앤다. 치수 안내 문장은 두지 않는다 (S15P31D110-370)
 */
function Greeting() {
  return (
    <div className="grid gap-1">
      <p className="text-body font-semibold">대화로도 만들 수 있어요</p>
      <p className="text-label">
        만들고 싶은 걸 적어주시면 3D 모델로 만들어드려요.
      </p>
    </div>
  );
}

/**
 * 모양이 아니라 색 · 조건을 적은 글(말로 만들기 해석이 조건 글로 읽음)에 대한 답. 그 글은 견적 요청 글로 넘긴다 (docs/screens.md 5장 37번).
 * 한 문장 답이라 제목처럼 굵게 두지 않고 글로만 둔다
 */
function HeldNotesReply() {
  return (
    <ChatCard>
      <p className="text-foreground">모양을 적어주시면 대화로 만들어드려요</p>
    </ChatCard>
  );
}
