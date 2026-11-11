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
import { ChatBubble, ChatCard, ChatNote } from '@/components/chat/chat-message';
import { ExampleChips } from '@/components/chat/example-chips';
import { Button, buttonVariants } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import { cn } from '@/lib/utils';
import { useSession } from '@/features/auth/hooks/use-session';
import { loginHref } from '@/features/auth/utils/login-redirect';
import { ModelDropZone } from '@/features/files/components/model-drop-zone';
import { LocalModelPreview } from '@/features/files/components/local-model-preview';
import { UploadChips } from '@/features/files/components/upload-chips';
import type { UploadItem } from '@/features/files/utils/upload-items';
import { useModelUploads } from '@/features/files/hooks/use-model-uploads';
import {
  setUploadUnit,
  useUploadUnit,
} from '@/features/files/stores/upload-unit-store';
import { MAX_MODEL_TEXT } from '@/features/model-jobs/api/contract';
import { GenChat } from '@/features/model-jobs/components/gen-chat';
import { useTextToModel } from '@/features/model-jobs/hooks/use-text-to-model';
import {
  genRecord,
  writeGenRecord,
} from '@/features/model-jobs/utils/gen-session';
import { isConditionText } from '@/features/model-jobs/utils/job-messages';
import { sentTexts } from '@/features/model-jobs/utils/sent-texts';
import { MAX_QUOTE_ITEMS, createQuote } from '../api/quotes-api';
import { useRecentQuotes } from '../hooks/use-recent-quotes';
import { createQuoteErrorMessage } from '../utils/create-quote-error-message';
import { MAX_INTERPRET_TEXT } from '../utils/interpret';
import { quoteEditPath } from '../utils/quote-route';
import { addExample, startRequestText } from '../utils/start-request';
import {
  ASSISTANT_COMPOSER,
  AssistantPanel,
  CONDITION_EXAMPLES,
  CONDITION_PLACEHOLDER,
  type AssistantTab,
} from './assistant-panel';
import { QuoteSteps } from './quote-steps';
import { RecentQuotes } from './recent-quotes';
import { RetryAlert } from './retry-alert';

/**
 * 눌러서 입력창을 채우는 모양 예시 (와이어프레임 v1.1 QuoteNewEmpty). 다시 온 고객도 셋 다 (최근 견적이 대화 칸을 쓰지 않음, S15P31D110-344)
 */
const SHAPE_EXAMPLES = [
  '아기 고양이 키링, 40mm',
  '책상용 이어폰 거치대',
  '이름 새긴 명판 10cm',
];

/** 확인 카드 · 되물음을 본 뒤 입력창 안 글 (와이어프레임 GenConfirm) */
const MORE_PLACEHOLDER = '더 바꾸고 싶은 점을 적어주세요';

/** 모델이 생기면 AI가 채우는 조건 (와이어프레임 v1.1 QuoteNewCondPreview). 칸 번호는 빼고 제목만 쓴다 (docs/screens.md 5장 5번) */
const CONDITIONS = [
  { title: '재질', description: '사용 목적에 맞는 재질' },
  { title: '수량', description: '모델별 출력 수량' },
  { title: '후처리', description: '세척 · 경화는 기본, 연마 · 도색 선택' },
  { title: '희망 수령일', description: '실제 일정은 확인 후 안내' },
];

type Note = { key: string; text: string };

/**
 * 02 모델 준비 · 빈 상태 (F1-01, F1-06, 와이어프레임 v1.1 QuoteNewEmpty · QuoteNewEmptyBack · QuoteNewDrag · QuoteNewCondPreview).
 * 왼쪽에서 파일을 올리고, 오른쪽 'AI 대화 / 제작 조건' 탭 아래 입력창에 모양 · 조건을 적는다.
 * 파일이 모두 올라가면 DRAFT 견적을 만들고 제작 조건으로 넘어간다. 올리지 못한 파일이 있으면 멈추고, 고객이 빼거나 다시 올린 뒤 계속한다.
 * 파일 없이 쓴 글은 말로 만들기(P2-06)로 읽는다. 확인 카드까지는 이 화면에 두고, '이대로 만들기'로 접수하면 빈 견적(품목 0개)을
 * 만들어 제작 조건 화면으로 넘어간다. 작업 번호는 이 탭에 적어 그 화면이 이어 보인다 (S15P31D110-236).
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
  const uploads = useModelUploads({ maxFiles: MAX_QUOTE_ITEMS });
  // 고른 단위는 제작 조건 화면에서 파일을 더 올릴 때도 쓴다 (docs/screens.md 5장 36번)
  const unit = useUploadUnit();
  const [creating, startCreating] = useTransition();
  const [createError, setCreateError] = useState<string | null>(null);
  const [tab, setTab] = useState<AssistantTab>('chat');
  // 이어 할 견적을 펼친 동안은 넓은 화면 두 칸 높이를 펼친 목록만큼 더 줄인다(아래 '파일 선택' · 입력창이 첫 화면에 남게)
  const [recentOpen, setRecentOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [notes, setNotes] = useState<Note[]>([]);
  const noteKey = useRef(0);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const morePicker = useRef<HTMLInputElement>(null);
  // 미리보기 칸에 그릴 올린 파일. 고르지 않았거나 고른 파일을 빼면 마지막에 올린 파일
  const [pickedKey, setPickedKey] = useState<string | null>(null);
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
  const shown =
    uploads.items.find((item) => item.key === pickedKey) ??
    uploads.items.at(-1) ??
    null;

  const create = (ids: string[]) =>
    startCreating(async () => {
      try {
        const quote = await createQuote({
          items: ids.map((fileId) => ({ fileId })),
          // 보내지 않고 입력창에 남은 글도 함께 넘긴다. 다음 화면으로 넘어가면 사라지기 때문이다
          requestText: startRequestText([
            ...notes.map((note) => note.text),
            draft,
          ]),
        });
        router.push(quoteEditPath(quote.quoteNo));
      } catch (error) {
        setCreateError(createQuoteErrorMessage(error));
      }
    });

  // '이대로 만들기'로 접수하면 빈 견적을 만들고 작업 번호를 그 견적에 적어 둔 뒤 제작 조건 화면으로 간다.
  // 모양 글은 말로 만들기가 쓰므로 요청 글에는 조건 글만 넘긴다(넘기면 모델이 생긴 뒤 조건 해석이 모양 글을 읽는다)
  const genJob = flow.jobEntry;
  const createForJob = (job: NonNullable<typeof genJob>) =>
    startGenCreating(async () => {
      setGenCreateError(null);
      try {
        const quote = await createQuote({
          items: [],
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
    if (!genJobId || genRequested.current === genJobId) return;
    genRequested.current = genJobId;
    createForEnteredJob();
  }, [genJobId]);

  // 파일을 다 올려도 바로 넘어가지 않는다. 더 올리거나 빼고, 미리보기로 확인한 뒤 '제작 조건 고르기'로 견적을 만든다 (S15P31D110-344)
  const next = () => {
    // 올린 파일(fileIds)로만 만든다. 올리지 못한 파일은 견적에 넣지 않고 그대로 두어, 만들기가 실패해도 다시 시도할 수 있다
    setCreateError(null);
    create(fileIds);
  };

  // 말로 만들기를 접수했으면 그 견적으로 넘어가므로 파일 · 글을 더 받지 않는다
  const genBusy = flow.creating || genJob !== undefined || genCreating;
  const locked = creating || genBusy;
  const addFiles = (files: File[]) => {
    setCreateError(null);
    uploads.add(files, unit);
  };
  const removeFile = (key: string) => {
    setCreateError(null);
    uploads.remove([key]);
  };
  // 파일 없이 쓴 글은 말로 만들기로 읽는다. 파일이 있거나 회원 고객이 아니면 조건 글로 들고 있다
  const send = (text: string) => {
    setDraft('');
    setTab('chat');
    if (member && uploads.items.length === 0) {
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
  // 예시는 보내지 않고 입력창에 더한다(쓰던 글은 지우지 않음). 고객이 고쳐서 보낼 수 있게 입력 칸으로 옮긴다
  const pickExample = (text: string) => {
    setDraft((prev) => addExample(prev, text));
    composerRef.current?.focus();
  };

  const returning = recent !== null && recent.quotes.length > 0;
  // 파일을 올렸으면 회원 글도 조건 글이다. 비회원처럼 오른쪽 칸을 조건 안내(인사 · 예시 · 입력창 안 글)로 바꾸고, 파일을 다 빼면 되돌린다 (S15P31D110-344)
  const hasFiles = uploads.items.length > 0;
  const conditionMode = guest || hasFiles;
  const hasProgress =
    uploads.items.length > 0 || creating || createError !== null;
  const talking = notes.length > 0 || flow.state.step !== 'idle';
  // 확인 카드 · 되물음을 본 뒤에는 더 바꿀 점을 적는다 (처음 글에 덧붙여 다시 읽는다)
  const more =
    flow.state.step === 'confirm' ||
    (flow.state.step === 'reply' &&
      flow.state.interpretation.kind === 'NEEDS_CLARIFICATION');

  return (
    <div className="grid gap-6 py-8 md:py-10">
      {/* 넓은 화면은 단계 표시를 제목 오른쪽, 좁으면 위. 읽는 순서는 단계 표시 → 본문 (14 접근성 규칙 1) */}
      <div className="flex flex-col gap-3 xl:flex-row-reverse xl:items-center xl:justify-between xl:gap-8">
        <QuoteSteps current="upload" className="py-0" />
        <h1 className="text-page">
          {/* 두 길(파일 · 말)은 아래 두 칸이 보여 제목은 짧게 묻는다. 비회원은 파일만 (S15P31D110-344) */}
          {guest ? '파일을 올려주세요' : '무엇을 만들까요?'}
        </h1>
      </div>

      {/* 처음부터 있는 상태 영역이어야 화면 읽기 프로그램이 바뀐 문구를 읽는다 */}
      <p role="status" className="sr-only">
        {creating || genCreating ? '견적을 만드는 중이에요' : ''}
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
          (펼친 목록은 넓은 화면에서 가로 한 줄이라 그 높이만큼 더) */}
      <div
        className={cn(
          'grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,28.75rem)]',
          !returning
            ? 'lg:h-[clamp(32rem,calc(100dvh-13rem),48rem)]'
            : recentOpen
              ? 'lg:h-[clamp(32rem,calc(100dvh-25rem),48rem)]'
              : 'lg:h-[clamp(32rem,calc(100dvh-18rem),48rem)]',
        )}
      >
        <ModelDropZone
          unit={unit}
          onUnitChange={setUploadUnit}
          onFiles={addFiles}
          disabled={locked}
          textToModel={!guest}
          stage={
            shown && (
              <UploadStage
                item={shown}
                file={uploads.fileOf(shown.key)}
                onRetry={uploads.retry}
              />
            )
          }
          tray={
            uploads.items.length > 0 && (
              <>
                <UploadChips
                  items={uploads.items}
                  selectedKey={shown?.key ?? null}
                  onSelect={setPickedKey}
                  onRemove={removeFile}
                  onAdd={() => morePicker.current?.click()}
                  disabled={locked}
                />
                {/* 칩 줄 '파일 추가'가 여는 고르기 창. 형식은 checkModelFile이 거른다(accept는 iOS Safari에서 막혀 두지 않음) */}
                <input
                  ref={morePicker}
                  type="file"
                  multiple
                  hidden
                  onChange={(event) => {
                    const files = Array.from(event.currentTarget.files ?? []);
                    if (files.length > 0) addFiles(files);
                    event.currentTarget.value = '';
                  }}
                />
              </>
            )
          }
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
            <NextStep
              creating={creating}
              createError={createError}
              busy={busy}
              doneCount={fileIds.length}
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
          tab={tab}
          onTabChange={setTab}
          composerRef={composerRef}
          chat={
            <>
              <ChatLog
                label="AI 대화"
                intro={
                  recent !== null &&
                  (hasFiles ? (
                    <FilesGreeting />
                  ) : guest ? (
                    <GuestGreeting loginPath={loginHref('/quote/new')} />
                  ) : (
                    <Greeting />
                  ))
                }
                // 인사가 보낸 글보다 늦게 오면(최근 견적을 불러온 뒤) 그때도 맨 아래로 내려 보낸 글이 밀려 안 보이지 않게 한다.
                // 보낸 글이 없으면 내리지 않는다(인사부터 보이게)
                scrollKey={
                  talking
                    ? `${notes.length}:${flow.state.step}:${recent === null}`
                    : 0
                }
                className="flex-1 px-4"
              >
                {notes.map((note) => (
                  <ChatBubble key={note.key}>{note.text}</ChatBubble>
                ))}
                {notes.length > 0 && (
                  <HeldNotesReply guest={guest} hasFiles={hasFiles} />
                )}
                <GenChat
                  flow={flow}
                  heldConditions
                  onOpenConditions={() => setTab('conditions')}
                />
                {genCreateError && genJob && (
                  <RetryAlert
                    message={genCreateError}
                    actionLabel="다시 시도"
                    onRetry={() => createForJob(genJob)}
                  />
                )}
              </ChatLog>
              {recent !== null && !talking && (
                <ExampleChips
                  label="눌러서 채우기"
                  examples={conditionMode ? CONDITION_EXAMPLES : SHAPE_EXAMPLES}
                  onPick={pickExample}
                  disabled={locked}
                  className="px-4"
                />
              )}
            </>
          }
          conditions={<ConditionsPreview hasFiles={hasFiles} />}
          composer={
            <ChatComposer
              {...ASSISTANT_COMPOSER}
              placeholder={
                more
                  ? MORE_PLACEHOLDER
                  : conditionMode
                    ? CONDITION_PLACEHOLDER
                    : ASSISTANT_COMPOSER.placeholder
              }
              value={draft}
              onValueChange={setDraft}
              onSend={send}
              inputRef={composerRef}
              disabled={locked}
              sending={flow.state.step === 'interpreting'}
              // 파일 없이 쓴 회원 고객 글은 말로 만들기(500자까지)로 간다
              maxLength={
                member && uploads.items.length === 0
                  ? MAX_MODEL_TEXT
                  : MAX_INTERPRET_TEXT
              }
            />
          }
        />
      </div>
    </div>
  );
}

/**
 * AI 대화 탭 인사 (와이어프레임 v1.1 QuoteNewEmpty). 다시 온 고객도 같다: 이어 할 견적은 제목 아래 줄에 있어 여기서 다시 말하지 않는다 (S15P31D110-344)
 */
function Greeting() {
  return (
    <>
      <ChatCard title="말로도 만들 수 있어요">
        {/* 두 문장이라 문장마다 줄을 바꾼다 (Sentences와 같은 방식, docs/screens.md 2장) */}
        <p className="text-foreground">
          만들고 싶은 걸 말로 적어주시면 3D 모델로 만들어드려요. <br />
          <strong className="font-semibold">피규어 · 키링 · 소품</strong>처럼
          모양이 중요한 물건에 잘 맞아요.
        </p>
        <ChatNote>치수가 정확해야 하는 부품은 파일로 올려주세요.</ChatNote>
      </ChatCard>
    </>
  );
}

/**
 * 파일을 올린 뒤 인사 (회원 · 비회원 같음). 이때 보내는 글은 조건 글이라 말로 만들기를 권하지 않는다.
 * 파일을 올리기 전 '파일을 올렸다면 …' 같은 조건문 안내는 두지 않고, 올린 뒤에 이 인사로 바꾼다 (S15P31D110-344)
 */
function FilesGreeting() {
  return (
    <ChatCard title="원하는 조건을 적어주세요">
      <p className="text-foreground">
        <Sentences text="재질 · 수량 · 수령일을 적어주시면 제작 조건 화면에서 AI가 채워드려요." />
      </p>
    </ChatCard>
  );
}

/**
 * 비회원 인사. 말로 만들기는 회원 고객만 쓰므로(작업 API) 쓸 수 없는 일을 약속하지 않고, 파일 · 조건 글을 안내한 뒤 로그인을 권한다.
 * 로그인은 '파일 선택'(주 버튼)과 다투지 않게 테두리 버튼으로 둔다 (S15P31D110-344)
 */
function GuestGreeting({ loginPath }: Readonly<{ loginPath: string }>) {
  return (
    <ChatCard title="원하는 조건을 적어주세요">
      <p className="text-foreground">
        <Sentences text="파일을 올리고 재질 · 수량 · 수령일을 적어주시면 ‘제작 조건’ 탭을 AI가 채워드려요." />
      </p>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
        <p className="text-label text-muted-foreground">
          말로 3D 모델을 만들려면 로그인해주세요.
        </p>
        <Link
          href={loginPath}
          className={buttonVariants({ variant: 'secondary', size: 'sm' })}
        >
          로그인
        </Link>
      </div>
    </ChatCard>
  );
}

/**
 * 모델 없이 들고 있는 조건 글에 대한 답. 파일을 올리거나 말로 만든 모델이 생기면 이 글로 조건을 채운다 (docs/screens.md 5장 37번).
 * 비회원은 파일을 올려야 모델이 생긴다(로그인 안내는 인사에 있다). 이미 파일을 올렸으면 다음 화면에서 채운다고 답한다 (S15P31D110-344)
 */
function HeldNotesReply({
  guest,
  hasFiles,
}: Readonly<{ guest: boolean; hasFiles: boolean }>) {
  return (
    <ChatCard
      title={
        hasFiles
          ? '제작 조건으로 넘어가면 이 글로 채워드려요'
          : guest
            ? '파일을 올리면 이 글로 조건을 채워드려요'
            : '모델이 생기면 이 글로 조건을 채워드려요'
      }
    />
  );
}

/**
 * 모델이 없을 때 제작 조건 탭: 무엇을 채울지 흐린 4줄로 미리 보여 준다 (와이어프레임 v1.1 QuoteNewCondPreview).
 * 'AI가 채워요'는 제목에만 두고 줄마다 되풀이하지 않는다. 넓은 화면(1280 × 800)에서 한 칸에 다 들어간다 (docs/screens.md 5장 37번)
 */
function ConditionsPreview({ hasFiles }: Readonly<{ hasFiles: boolean }>) {
  return (
    <div className="grid gap-4">
      <div className="grid gap-1">
        <h2 className="text-title font-semibold">
          {hasFiles
            ? '제작 조건으로 넘어가면 AI가 채워드려요'
            : '모델이 생기면 AI가 채워드려요'}
        </h2>
        {/* AI가 채운 뒤 고객이 바꾼다. '고르면'은 누가 고르는지 엇갈려 쓰지 않는다 (S15P31D110-344) */}
        <p className="text-label text-muted-foreground">
          채운 뒤에 바꿀 수 있어요.
        </p>
      </div>
      {/* 넓은 화면은 2 × 2로 두어 다시 온 고객(두 칸이 접은 줄만큼 낮음)도 1280 × 800 한 칸에 들게 한다 (S15P31D110-344) */}
      <ul className="grid gap-2 lg:grid-cols-2">
        {CONDITIONS.map((condition) => (
          <li
            key={condition.title}
            className="grid gap-0.5 rounded-card border border-dashed border-border px-4 py-3"
          >
            <p className="text-label font-semibold text-muted-foreground">
              {condition.title}
            </p>
            <p className="text-caption text-muted-foreground">
              {condition.description}
            </p>
          </li>
        ))}
      </ul>
      {/* 대화 카드 밖(카드 바탕 위)이라 옅은 바탕 상자로 묶는다. 대화 카드 안에서는 위 구분선만 (docs/ui-rules.md 3.2) */}
      <ChatNote boxed>조건을 미리 적어두셔도 돼요.</ChatNote>
    </div>
  );
}

/**
 * 미리보기 칸에 그린 올린 파일 (S15P31D110-344). 올리는 동안에도 고른 원본을 3D로 보이고,
 * 올리지 못한 파일이면 아래에 까닭과 '다시 시도'(실패만)를 둔다. 빼기는 칩의 ✕로 한다
 */
function UploadStage({
  item,
  file,
  onRetry,
}: Readonly<{
  item: UploadItem;
  file: File | undefined;
  onRetry: (key: string) => void;
}>) {
  const problem = item.status === 'rejected' || item.status === 'failed';
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <LocalModelPreview
        key={item.key}
        fileKey={item.key}
        name={item.name}
        file={file}
      />
      {problem && item.message && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-card bg-danger-bg px-4 py-2">
          <p
            role="alert"
            className="min-w-0 grow basis-40 text-label text-danger"
          >
            {/* 칩이 여럿이면 어느 파일인지 문구 앞에 이름을 둔다 (S15P31D110-344) */}
            <span className="font-semibold break-all">{item.name}</span>
            <span aria-hidden="true"> · </span>
            {item.message}
          </p>
          {item.status === 'failed' && (
            <Button variant="soft" size="sm" onClick={() => onRetry(item.key)}>
              다시 시도
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

type NextStepProps = {
  creating: boolean;
  createError: string | null;
  busy: boolean;
  /** 다 올린 파일 수 */
  doneCount: number;
  problemCount: number;
  onNext: () => void;
  onRetryCreate: () => void;
};

/**
 * 파일 칸 아래 다음 할 일 (S15P31D110-344): 다 올릴 때까지 기다렸다가 고객이 '제작 조건 고르기'로 넘어간다.
 * 올리지 못한 파일이 있으면 그 파일을 빼고 '올린 파일로 계속'. 견적을 만드는 중 · 실패도 이 자리에 둔다
 */
function NextStep({
  creating,
  createError,
  busy,
  doneCount,
  problemCount,
  onNext,
  onRetryCreate,
}: Readonly<NextStepProps>) {
  if (createError && !creating) {
    // 누른 버튼이 사라지므로 '다시 시도'로 포커스를 옮겨 키보드 · 화면 읽기 고객이 실패를 놓치지 않게 한다 (S15P31D110-344)
    return (
      <RetryAlert
        message={createError}
        actionLabel="다시 시도"
        onRetry={onRetryCreate}
        autoFocus
      />
    );
  }
  // 만드는 동안에도 버튼을 그대로 두고 처리 중으로만 바꾼다(버튼이 사라지면 키보드 포커스가 페이지 처음으로 돌아간다)
  const status = creating
    ? '견적을 만드는 중이에요'
    : busy
      ? '파일을 올리는 중이에요'
      : problemCount > 0
        ? doneCount > 0
          ? `올리지 못한 ${problemCount}개는 빼고 만들어요`
          : '다시 올리거나 다른 파일을 골라주세요.'
        : `파일 ${doneCount}개를 올렸어요`;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      {/* 만드는 중 문구는 위 상태 영역이 읽어 주므로 여기서는 두 번 읽지 않는다 */}
      <p
        aria-live={creating ? 'off' : 'polite'}
        className="min-w-0 text-label text-muted-foreground"
      >
        {status}
      </p>
      <Button
        variant="primary"
        disabled={busy || doneCount === 0}
        loading={creating}
        onClick={onNext}
      >
        {problemCount > 0 && doneCount > 0
          ? '올린 파일로 계속'
          : '제작 조건 고르기'}
      </Button>
    </div>
  );
}
