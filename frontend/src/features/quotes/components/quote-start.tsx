'use client';

import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useTransition,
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
import { UploadChips } from '@/features/files/components/upload-chips';
import { UploadStage } from '@/features/files/components/upload-stage';
import { loginHref } from '@/features/auth/utils/login-redirect';
import { useModelUploads } from '@/features/files/hooks/use-model-uploads';
import { MAX_MODEL_TEXT } from '@/features/model-jobs/api/contract';
import { GenChat } from '@/features/model-jobs/components/gen-chat';
import { GenStage } from '@/features/model-jobs/components/gen-stage';
import { GenUploadChip } from '@/features/model-jobs/components/gen-upload-chip';
import { useTextToModel } from '@/features/model-jobs/hooks/use-text-to-model';
import {
  genRecord,
  writeGenRecord,
} from '@/features/model-jobs/utils/gen-session';
import {
  GEN_CONFIRM_TEXT,
  genPending,
} from '@/features/model-jobs/utils/gen-limit';
import { genChipName, genStatus } from '@/features/model-jobs/utils/gen-status';
import { isConditionText } from '@/features/model-jobs/utils/job-messages';
import { sentTexts } from '@/features/model-jobs/utils/sent-texts';
import { MAX_QUOTE_ITEMS, createQuote } from '../api/quotes-api';
import { useRecentQuotes } from '../hooks/use-recent-quotes';
import { createQuoteErrorMessage } from '../utils/create-quote-error-message';
import { MAX_INTERPRET_TEXT } from '../utils/interpret';
import { quoteEditPath } from '../utils/quote-route';
import { startRequestText } from '../utils/start-request';
import {
  ASSISTANT_COMPOSER,
  AssistantPanel,
  type AssistantTab,
} from './assistant-panel';
import { useFlashNotice } from './flash-notice';
import { QuoteSteps } from './quote-steps';
import { RecentQuotes } from './recent-quotes';
import { RetryAlert } from './retry-alert';
import { UploadNextStep } from './upload-next-step';

/** 말로 만들기를 접수했지만 올리지 못한 파일이 있어 넘어가지 않을 때 버튼 옆 안내 (!403 리뷰 P4) */
const GEN_FILES_HELD_TEXT = '올리지 못한 파일을 빼거나 다시 올려주세요';

/** 칩 줄에서 말로 만드는 칩을 고른 키 (올린 파일 칩 키와 겹치지 않는다) */
const GEN_KEY = 'gen';

/** 비회원이 파일을 올리기 전 막힌 입력창 안 글 (S15P31D110-370) */
const GUEST_PLACEHOLDER = '대화로 만들려면 로그인해주세요';

/** 확인 카드 · 되물음을 본 뒤 입력창 안 글 (와이어프레임 GenConfirm) */
const MORE_PLACEHOLDER = '더 바꾸고 싶은 점을 적어주세요';

type Note = { key: string; text: string };

/**
 * 02 모델 준비 · 빈 상태 (F1-01, F1-06, 와이어프레임 v1.1 QuoteNewEmpty · QuoteNewEmptyBack · QuoteNewDrag · QuoteNewCondPreview).
 * 왼쪽에서 파일을 올리고, 오른쪽 'AI 대화 / 제작 조건' 탭 아래 입력창에 모양 · 조건을 적는다.
 * 파일이 모두 올라가면 DRAFT 견적을 만들고 제작 조건으로 넘어간다. 올리지 못한 파일이 있으면 멈추고, 고객이 빼거나 다시 올린 뒤 계속한다.
 * 회원이 쓴 글은 파일을 올렸어도 말로 만들기(P2-06)로 읽는다(2차 QA 30번). 글을 보내면 칩 줄에 말로 만드는 칩이 생기고 미리보기에 그 모델을 보인다.
 * 확인 카드까지는 이 화면에 두고, '이대로 만들기'로 접수하면 올리는 중인 파일이 끝나기를 기다려 올린 파일로 견적을 만들고 넘어간다.
 * 넘어간 화면은 모델을 확정할 때까지 모델 준비로 이어 보인다. 작업 번호는 이 탭에 적어 그 화면이 이어 보인다 (S15P31D110-236).
 * 파일을 올리는 중에 쓴 글과 색 · 조건 글은 들고 있다가 견적을 만들 때 요청 글로 넘긴다 (docs/screens.md 5장 37번).
 * 말로 만들기는 회원 고객만 쓴다. 비회원은 글을 조건 글로 들고 있고 로그인을 안내한다.
 * 다시 온 고객(최근 견적이 있음)에게는 제목 아래에 이어 할 견적을 접은 한 줄로 둔다(AI 대화 탭은 새로 만들기만). 불러오는 동안은 인사를 비워 둔다
 */
export function QuoteStart() {
  const router = useRouter();
  const { status, user } = useSession();
  // 말로 만들기 작업 API는 회원 고객만 쓴다 (docs/api.md 14장)
  const member = status === 'authenticated' && user?.role === 'CUSTOMER';
  // 비회원은 말로 만들기를 쓸 수 없어 처음부터 파일 · 조건 글만 안내하고 로그인을 권한다 (S15P31D110-344).
  // 세션을 확인하는 동안은 회원처럼 둔다(다시 온 회원 화면이 깜빡이지 않게)
  const guest = status === 'guest';
  const recent = useRecentQuotes(member ? user.publicId : null);
  const uploads = useModelUploads({
    maxFiles: MAX_QUOTE_ITEMS,
  });
  const [creating, startCreating] = useTransition();
  const [createError, setCreateError] = useState<string | null>(null);
  const createInFlight = useRef(false);
  const [tab, setTab] = useState<AssistantTab>('chat');
  // 이어 할 견적을 펼친 동안은 넓은 화면 두 칸 높이를 펼친 목록만큼 더 줄인다(아래 '파일 선택' · 입력창이 첫 화면에 남게)
  const [recentOpen, setRecentOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [notes, setNotes] = useState<Note[]>([]);
  const noteKey = useRef(0);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  // 미리보기 칸에 그릴 칩: 올린 파일 키 또는 말로 만드는 칩(GEN_KEY). 고르지 않았거나 고른 파일을 빼면 마지막에 올린 파일
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  // '제작 조건 고르기'를 눌렀는데 확정하지 않은 말로 만들기가 있으면 잠깐 띄우는 안내
  const flash = useFlashNotice();
  // 말로 만들기: 접수한 작업마다 빈 견적을 한 번만 만든다
  const flow = useTextToModel();
  const [genCreating, startGenCreating] = useTransition();
  const [genCreateError, setGenCreateError] = useState<string | null>(null);
  const genRequested = useRef<string | null>(null);
  // 색 · 조건 글이면 조건 글로 들고 있다 (해석마다 한 번, 렌더 중 상태 맞추기)
  const [heldId, setHeldId] = useState<string | null>(null);
  if (
    flow.state.step === 'reply' &&
    isConditionText(flow.state.interpretation) &&
    heldId !== flow.state.interpretation.interpretationId
  ) {
    const { interpretationId } = flow.state.interpretation;
    // 덧붙여 다시 해석한 글이면 보낸 차례대로 말풍선을 나눠 든다
    const held = sentTexts(flow.state.text, flow.state.parts).map(
      (text, index) => ({ key: `${interpretationId}:${index}`, text }),
    );
    setHeldId(interpretationId);
    setNotes((prev) => [...prev, ...held]);
  }

  const { busy, problemCount, fileIds } = uploads;
  // 모양 글을 보냈으면 칩 줄 끝에 말로 만드는 칩을 둔다(파일이 없으면 그 칩만). 빼면 처음으로 돌아간다.
  // 색 · 조건 · 거절 답만 있으면 만들 모델이 없어 칩을 두지 않는다
  const genChip = genPending(flow.state, flow.versions.length);
  const genView =
    genChip && (pickedKey === GEN_KEY || uploads.items.length === 0);
  const shown =
    uploads.items.find((item) => item.key === pickedKey) ??
    uploads.items.at(-1) ??
    null;
  const genName = genChipName(flow.state, flow.versions);
  const genState = genChip
    ? genStatus(flow.state, flow.tracked.job, flow.versions, genName)
    : null;

  const create = (ids?: string[]) => {
    if (createInFlight.current) return;
    createInFlight.current = true;
    startCreating(async () => {
      try {
        const ready =
          ids ?? (await uploads.uploadSelected())?.map((item) => item.fileId);
        if (!ready) return;
        const quote = await createQuote({
          items: ready.map((fileId) => ({ fileId })),
          // 보내지 않고 입력창에 남은 글도 함께 넘긴다. 다음 화면으로 넘어가면 사라지기 때문이다
          requestText: startRequestText([
            ...notes.map((note) => note.text),
            draft,
          ]),
        });
        router.push(quoteEditPath(quote.quoteNo));
      } catch (error) {
        setCreateError(createQuoteErrorMessage(error));
      } finally {
        createInFlight.current = false;
      }
    });
  };

  // '이대로 만들기'로 접수하면 올린 파일로 견적을 만들고 작업 번호를 그 견적에 적어 둔 뒤 그 견적 화면(모델 준비)으로 간다.
  // 올리는 중인 파일은 끝날 때까지 기다린다(아래 효과). 올리지 못한 파일이 있으면 알리지 않고 빼지 않는다:
  // 멈춰서 그 파일을 빼거나 다시 올리게 하고, '올린 파일로 계속'을 누르면 그때 빼고 넘어간다(파일 길과 같은 흐름, !403 리뷰 P4).
  // 모양 글은 말로 만들기가 쓰므로 요청 글에는 조건 글만 넘긴다(넘기면 모델이 생긴 뒤 조건 해석이 모양 글을 읽는다)
  const genJob = flow.jobEntry;
  const createForJob = (job: NonNullable<typeof genJob>) =>
    startGenCreating(async () => {
      setGenCreateError(null);
      try {
        const ready = await uploads.uploadSelected();
        if (ready === null) {
          genRequested.current = null;
          return;
        }
        const quote = await createQuote({
          items: ready.map(({ fileId }) => ({ fileId })),
          requestText: startRequestText(notes.map((note) => note.text)),
        });
        writeGenRecord(quote.quoteNo, genRecord([], 0, job));
        router.push(quoteEditPath(quote.quoteNo));
      } catch (error) {
        setGenCreateError(createQuoteErrorMessage(error));
      }
    });
  const createForEnteredJob = useEffectEvent(() => {
    if (genJob) createForJob(genJob);
  });
  const genJobId = genJob?.jobId;
  useEffect(() => {
    if (
      !genJobId ||
      busy ||
      problemCount > 0 ||
      genRequested.current === genJobId
    )
      return;
    genRequested.current = genJobId;
    createForEnteredJob();
  }, [genJobId, busy, problemCount]);
  // 접수했지만 올리지 못한 파일이 있어 넘어가지 않고 기다리는 중
  const genHeld =
    genJob !== undefined && !busy && problemCount > 0 && !genCreating;

  // 파일을 다 올려도 바로 넘어가지 않는다. 더 올리거나 빼고, 미리보기로 확인한 뒤 '제작 조건 고르기'로 견적을 만든다 (S15P31D110-344)
  const next = () => {
    // 접수한 말로 만들기가 올리지 못한 파일 때문에 기다리는 중이면 '올린 파일로 계속'으로 그 파일을 빼고 넘어간다
    if (genJob) {
      genRequested.current = genJob.jobId;
      createForJob(genJob);
      return;
    }
    // 확정하지 않은 말로 만들기가 있으면 넘어가지 않는다 (2차 QA 묶음 ④ 7번)
    if (genChip) {
      flash.show(GEN_CONFIRM_TEXT);
      return;
    }
    // 올린 파일(fileIds)로만 만든다. 올리지 못한 파일은 견적에 넣지 않고 그대로 두어, 만들기가 실패해도 다시 시도할 수 있다
    setCreateError(null);
    create();
  };

  // 말로 만들기를 접수했으면 그 견적으로 넘어가므로 파일 · 글을 더 받지 않는다
  const genBusy = flow.creating || genJob !== undefined || genCreating;
  const locked = creating || genBusy || busy;
  // 올리지 못한 파일 때문에 기다리는 동안은 그 파일을 뺄 수 있다(새 파일은 받지 않는다)
  const chipsLocked = genHeld ? creating || genCreating : locked;
  const addFiles = (files: File[]) => {
    setCreateError(null);
    uploads.add(files);
  };
  const removeFile = (key: string) => {
    setCreateError(null);
    uploads.remove([key]);
  };
  // 회원 글은 파일이 있어도 말로 만들기로 읽고 그 칩을 고른다(2차 QA 30번). 회원 고객이 아니면 조건 글로 들고 있다
  const send = (text: string) => {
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
    noteKey.current += 1;
    const key = `note-${noteKey.current}`;
    setNotes((prev) => [...prev, { key, text }]);
  };
  // 말로 만드는 칩 빼기: 접수 전이라 서버에 남는 것이 없어 묻지 않고 처음으로 돌린다
  const removeGen = () => {
    flow.reset();
    if (pickedKey === GEN_KEY) setPickedKey(null);
  };

  const returning = recent !== null && recent.quotes.length > 0;
  // 비회원은 파일 업로드 여부와 관계없이 로그인한 뒤 대화를 쓸 수 있다.
  const guestLocked = guest;
  const hasProgress =
    uploads.items.length > 0 || creating || createError !== null;
  const talking = notes.length > 0 || flow.state.step !== 'idle';
  // 확인 카드 · 되물음을 본 뒤에는 더 바꿀 점을 적는다 (처음 글에 덧붙여 다시 읽는다)
  const more =
    flow.state.step === 'confirm' ||
    (flow.state.step === 'reply' &&
      flow.state.interpretation.kind === 'NEEDS_CLARIFICATION');

  return (
    // 위 여백은 제작 조건 화면과 같게 두어 단계 표시가 화면을 넘어가도 같은 자리에 있다 (S15P31D110-380)
    <div className="grid gap-6 pt-6 pb-8 md:pt-10 md:pb-10 lg:pt-6">
      {/* 넓은 화면은 단계 표시를 제목 오른쪽, 좁으면 위. 읽는 순서는 단계 표시 → 본문 (14 접근성 규칙 1) */}
      <div className="flex flex-col gap-3 xl:flex-row-reverse xl:items-center xl:justify-between xl:gap-8">
        <QuoteSteps current="upload" className="py-0" />
        {/* 두 길(파일 · 대화)은 아래 두 칸이 보여 제목은 짧게 묻는다. 비회원도 같다 (S15P31D110-370) */}
        {/* 흰 글자가 두 칸보다 튀지 않게 살짝 낮춘다 (S15P31D110-370) */}
        <h1 className="text-page text-foreground">무엇을 만들까요?</h1>
      </div>

      {/* 처음부터 있는 상태 영역이어야 화면 읽기 프로그램이 바뀐 문구를 읽는다 */}
      <p role="status" className="sr-only">
        {busy
          ? '파일을 올리는 중이에요'
          : creating || genCreating
            ? '견적을 만드는 중이에요'
            : ''}
      </p>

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
          !returning
            ? 'lg:h-[clamp(32rem,calc(100dvh-12rem),48rem)]'
            : recentOpen
              ? 'lg:h-[clamp(32rem,calc(100dvh-24rem),48rem)]'
              : 'lg:h-[clamp(32rem,calc(100dvh-17rem),48rem)]',
        )}
      >
        <ModelDropZone
          unit={!genView && shown ? uploads.unitOf(shown.key) : undefined}
          unitDisabled={shown?.status !== 'selected'}
          onUnitChange={(value) => {
            if (shown) uploads.setUnit(shown.key, value);
          }}
          onFiles={addFiles}
          disabled={locked}
          textToModel={!guest}
          stage={
            genView ? (
              <GenStage flow={flow} />
            ) : (
              shown && (
                <UploadStage
                  item={shown}
                  file={uploads.fileOf(shown.key)}
                  unit={uploads.unitOf(shown.key)}
                  onRetry={uploads.retry}
                />
              )
            )
          }
          // 칩 줄 끝 '파일 추가'는 칩 수와 상관없이 머리 줄 오른쪽 끝에 고정된다(ModelDropZone, S15P31D110-370)
          tray={
            (uploads.items.length > 0 || genChip) && (
              <UploadChips
                items={uploads.items}
                selectedKey={genView ? null : (shown?.key ?? null)}
                onSelect={setPickedKey}
                onRemove={removeFile}
                disabled={chipsLocked}
                after={
                  genChip && (
                    <GenUploadChip
                      name={genName}
                      badge={genState?.badge ?? null}
                      dot={false}
                      selected={genView}
                      onSelect={() => setPickedKey(GEN_KEY)}
                      // 읽는 중 · 접수 뒤(견적으로 넘어감)에는 빼지 않는다
                      onRemove={
                        flow.state.step === 'interpreting' || genBusy
                          ? undefined
                          : removeGen
                      }
                    />
                  )
                }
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
              notice={genHeld ? GEN_FILES_HELD_TEXT : flash.text}
              creating={creating || genCreating}
              creatingText={
                busy ? '파일을 올리는 중이에요' : '견적을 만드는 중이에요'
              }
              createError={createError}
              busy={busy}
              doneCount={fileIds.length}
              selectedCount={uploads.selectedCount}
              problemCount={problemCount}
              onNext={next}
              onRetryCreate={() => {
                setCreateError(null);
                create(fileIds);
              }}
            />
          )}
        </ModelDropZone>

        <AssistantPanel
          singleTab="chat"
          tab={tab}
          onTabChange={setTab}
          composerRef={composerRef}
          // 비회원은 파일을 올리기 전에 AI 대화 칸 전체를 어둡게 덮고 로그인으로 보낸다 (S15P31D110-370)
          overlay={
            guestLocked && (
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
            )
          }
          chat={
            <>
              {/* 인사는 대화 칸 가운데에 입력창 안 글과 같은 흐린 글로 두고, 글을 보내 대화가 시작되면 없앤다 (S15P31D110-370) */}
              {recent !== null && !talking && (
                <div className="grid flex-1 place-content-center px-6 py-4 text-center break-keep text-muted-foreground">
                  {!guest && <Greeting />}
                </div>
              )}
              {/* 알림 영역(role="log")은 처음부터 두어야 새 글을 읽는다. 대화 전에는 높이 없이 둔다 */}
              <ChatLog
                label="AI 대화"
                scrollKey={talking ? `${notes.length}:${flow.state.step}` : 0}
                className={cn('px-4', talking && 'flex-1')}
              >
                {notes.map((note) => (
                  <ChatBubble key={note.key}>{note.text}</ChatBubble>
                ))}
                {notes.length > 0 && <HeldNotesReply />}
                <GenChat flow={flow} heldConditions />
                {genCreateError && genJob && (
                  <RetryAlert
                    message={genCreateError}
                    actionLabel="다시 시도"
                    onRetry={() => createForJob(genJob)}
                  />
                )}
              </ChatLog>
              {/* 예시 칩은 두지 않는다 (2차 QA 31번) */}
            </>
          }
          conditions={null}
          composer={
            <ChatComposer
              {...ASSISTANT_COMPOSER}
              placeholder={
                guestLocked
                  ? GUEST_PLACEHOLDER
                  : more
                    ? MORE_PLACEHOLDER
                    : ASSISTANT_COMPOSER.placeholder
              }
              value={draft}
              onValueChange={setDraft}
              onSend={send}
              inputRef={composerRef}
              disabled={locked || guestLocked}
              sending={flow.state.step === 'interpreting'}
              // 회원 고객 글은 말로 만들기(500자까지)로 간다
              maxLength={member ? MAX_MODEL_TEXT : MAX_INTERPRET_TEXT}
            />
          }
        />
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
