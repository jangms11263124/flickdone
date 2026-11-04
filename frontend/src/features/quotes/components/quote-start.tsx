'use client';

import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useTransition,
} from 'react';
import { useRouter } from 'next/navigation';
import { LoaderCircle, TriangleAlert } from 'lucide-react';
import { ChatComposer } from '@/components/chat/chat-composer';
import { ChatLog } from '@/components/chat/chat-log';
import { ChatBubble, ChatCard, ChatNote } from '@/components/chat/chat-message';
import { ExampleChips } from '@/components/chat/example-chips';
import { Button } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import { useSession } from '@/features/auth/hooks/use-session';
import { ModelDropZone } from '@/features/files/components/model-drop-zone';
import { UploadList } from '@/features/files/components/upload-list';
import { useModelUploads } from '@/features/files/hooks/use-model-uploads';
import type { LengthUnit } from '@/features/files/utils/model-file';
import { modelJobsPreviewEnabled } from '@/features/model-jobs/utils/model-jobs-flag';
import { MAX_QUOTE_ITEMS, createQuote } from '../api/quotes-api';
import { useRecentQuotes } from '../hooks/use-recent-quotes';
import { createQuoteErrorMessage } from '../utils/create-quote-error-message';
import { MAX_INTERPRET_TEXT } from '../utils/interpret';
import { quoteEditPath } from '../utils/quote-route';
import { addExample, startRequestText } from '../utils/start-request';
import {
  ASSISTANT_COMPOSER,
  AssistantPanel,
  type AssistantTab,
} from './assistant-panel';
import { QuoteSteps } from './quote-steps';
import { RecentQuotes } from './recent-quotes';

/**
 * 눌러서 입력창을 채우는 예시. 다시 온 고객에게는 앞의 둘만.
 * 말로 만들기가 열려 있으면 모양 예시(와이어프레임 v1.1 QuoteNewEmpty), 닫혀 있으면 보낸 글을 조건으로만 쓰므로 조건 예시 (docs/screens.md 5장 39번)
 */
const SHAPE_EXAMPLES = [
  '아기 고양이 키링, 40mm',
  '책상용 이어폰 거치대',
  '이름 새긴 명판 10cm',
];
const CONDITION_EXAMPLES = [
  '흰색으로 5개',
  '다음 주 금요일까지',
  '표면은 매끈하게',
];

function startExamples(returning: boolean, textToModel: boolean) {
  const examples = textToModel ? SHAPE_EXAMPLES : CONDITION_EXAMPLES;
  return returning ? examples.slice(0, 2) : examples;
}

/** 말로 만들기가 닫혀 있을 때(운영 빌드) 입력창 안 글. 모양을 만들어 준다고 하지 않는다 (docs/screens.md 5장 39번) */
const CONDITION_PLACEHOLDER = '원하는 조건을 적어주세요';

/** 모델이 생기면 AI가 채우는 조건 (와이어프레임 v1.1 QuoteNewCondPreview). 칸 번호는 빼고 제목만 쓴다 (docs/screens.md 5장 5번) */
const CONDITIONS = [
  { title: '재질', description: '사용 목적에 맞는 재질' },
  { title: '수량', description: '모델별 출력 수량' },
  { title: '후처리', description: '세척 · 경화는 기본, 연마 · 도색 선택' },
  { title: '희망 수령일', description: '실제 일정은 확인 후 안내' },
];

type Note = { key: number; text: string };

/**
 * 02 모델 준비 · 빈 상태 (F1-01, F1-06, 와이어프레임 v1.1 QuoteNewEmpty · QuoteNewEmptyBack · QuoteNewDrag · QuoteNewCondPreview).
 * 왼쪽에서 파일을 올리고, 오른쪽 'AI 대화 / 제작 조건' 탭 아래 입력창에 모양 · 조건을 적는다.
 * 파일이 모두 올라가면 DRAFT 견적을 만들고 제작 조건으로 넘어간다. 올리지 못한 파일이 있으면 멈추고, 고객이 빼거나 다시 올린 뒤 계속한다.
 * 모델 없이 보낸 글은 들고 있다가 견적을 만들 때 요청 글로 넘긴다. 말로 만들기가 연결되기 전에는 모든 글을 조건 글로 본다 (docs/screens.md 5장 37번).
 * 말로 만들기가 닫혀 있으면(운영 빌드) 제목 · 인사 · 입력창 · 미리보기 칸 모두 파일 중심으로 쓴다(할 수 없는 일을 안내하지 않음, 5장 39 · 40번).
 * 다시 온 고객(최근 견적이 있음)에게는 AI 대화 탭 맨 위에 최근 견적을 보여 준다. 불러오는 동안은 대화를 비워 둔다
 */
export function QuoteStart() {
  const textToModel = modelJobsPreviewEnabled();
  const router = useRouter();
  const { status, user } = useSession();
  const recent = useRecentQuotes(
    status === 'authenticated' && user?.role === 'CUSTOMER'
      ? user.publicId
      : null,
  );
  const uploads = useModelUploads({ maxFiles: MAX_QUOTE_ITEMS });
  const [unit, setUnit] = useState<LengthUnit>('MM');
  const [creating, startCreating] = useTransition();
  const [createError, setCreateError] = useState<string | null>(null);
  const [tab, setTab] = useState<AssistantTab>('chat');
  const [draft, setDraft] = useState('');
  const [notes, setNotes] = useState<Note[]>([]);
  const noteKey = useRef(0);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  // 같은 파일 묶음으로 견적을 두 번 만들지 않는다
  const requestedFor = useRef<string | null>(null);

  const { busy, problemCount, fileIds } = uploads;
  const ready = !busy && problemCount === 0 && fileIds.length > 0;
  const batchKey = fileIds.join(',');

  const create = (ids: string[]) =>
    startCreating(async () => {
      try {
        const quote = await createQuote({
          items: ids.map((fileId) => ({ fileId })),
          // 보내지 않고 입력창에 남은 글도 함께 넘긴다. 파일이 다 올라가면 바로 다음 화면으로 넘어가 사라지기 때문이다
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

  // 파일 묶음이 바뀌었을 때만 부르고, 부를 때는 최신 fileIds · 보낸 글 · 입력창 글을 쓴다
  const createForBatch = useEffectEvent(() => create(fileIds));
  useEffect(() => {
    if (!ready || requestedFor.current === batchKey) return;
    requestedFor.current = batchKey;
    createForBatch();
  }, [ready, batchKey]);

  const locked = creating;
  const addFiles = (files: File[]) => {
    setCreateError(null);
    uploads.add(files, unit);
  };
  const removeFile = (key: string) => {
    setCreateError(null);
    uploads.remove([key]);
  };
  const send = (text: string) => {
    noteKey.current += 1;
    const key = noteKey.current;
    setNotes((prev) => [...prev, { key, text }]);
    setDraft('');
    setTab('chat');
  };
  // 예시는 보내지 않고 입력창에 더한다(쓰던 글은 지우지 않음). 고객이 고쳐서 보낼 수 있게 입력 칸으로 옮긴다
  const pickExample = (text: string) => {
    setDraft((prev) => addExample(prev, text));
    composerRef.current?.focus();
  };

  const returning = recent !== null && recent.quotes.length > 0;
  const hasProgress =
    uploads.items.length > 0 || creating || createError !== null;

  return (
    <div className="grid gap-6 py-8 md:py-10">
      {/* 넓은 화면은 단계 표시를 제목 오른쪽, 좁으면 위. 읽는 순서는 단계 표시 → 본문 (14 접근성 규칙 1) */}
      <div className="flex flex-col gap-3 xl:flex-row-reverse xl:items-center xl:justify-between xl:gap-8">
        <QuoteSteps current="upload" className="py-0" />
        <h1 className="text-page">
          {textToModel
            ? '파일을 올리거나, 만들고 싶은 걸 말해주세요'
            : '만들 파일을 올려주세요'}
        </h1>
      </div>

      {/* 처음부터 있는 상태 영역이어야 화면 읽기 프로그램이 바뀐 문구를 읽는다 */}
      <p role="status" className="sr-only">
        {creating ? '견적을 만드는 중이에요' : ''}
      </p>

      {/* 넓은 화면은 두 칸 높이를 화면에 맞추고, 대화는 칸 안에서 스크롤한다(입력창이 늘 보이게) */}
      <div className="grid gap-6 lg:h-[clamp(32rem,calc(100dvh-13rem),48rem)] lg:grid-cols-[minmax(0,1fr)_minmax(0,28.75rem)]">
        <ModelDropZone
          unit={unit}
          onUnitChange={setUnit}
          onFiles={addFiles}
          disabled={locked}
          textToModel={textToModel}
        >
          {hasProgress && (
            <>
              <UploadList
                items={uploads.items}
                onRetry={uploads.retry}
                onRetryNow={uploads.retryNow}
                onRemove={removeFile}
                disabled={locked}
              />
              <NextStep
                creating={creating}
                createError={createError}
                canSkipProblems={
                  !busy && problemCount > 0 && fileIds.length > 0
                }
                problemCount={problemCount}
                onRetryCreate={() => {
                  setCreateError(null);
                  create(fileIds);
                }}
                onSkipProblems={uploads.removeProblems}
              />
            </>
          )}
        </ModelDropZone>

        <AssistantPanel
          tab={tab}
          onTabChange={setTab}
          chat={
            <>
              <ChatLog
                label="AI 대화"
                intro={
                  recent !== null && (
                    <>
                      {returning && <RecentQuotes {...recent} />}
                      <Greeting
                        returning={returning}
                        textToModel={textToModel}
                      />
                    </>
                  )
                }
                // 최근 견적이 보낸 글보다 늦게 오면 그때도 맨 아래로 내려 보낸 글이 밀려 안 보이지 않게 한다.
                // 보낸 글이 없으면 내리지 않는다(최근 견적부터 보이게)
                scrollKey={
                  notes.length > 0 ? `${notes.length}:${recent === null}` : 0
                }
                className="flex-1 px-4"
              >
                {notes.map((note) => (
                  <ChatBubble key={note.key}>{note.text}</ChatBubble>
                ))}
                {notes.length > 0 && <HeldNotesReply />}
              </ChatLog>
              {recent !== null && notes.length === 0 && (
                <ExampleChips
                  label="눌러서 채우기"
                  examples={startExamples(returning, textToModel)}
                  onPick={pickExample}
                  disabled={locked}
                  className="px-4"
                />
              )}
            </>
          }
          conditions={<ConditionsPreview />}
          composer={
            <ChatComposer
              {...ASSISTANT_COMPOSER}
              placeholder={
                textToModel
                  ? ASSISTANT_COMPOSER.placeholder
                  : CONDITION_PLACEHOLDER
              }
              value={draft}
              onValueChange={setDraft}
              onSend={send}
              inputRef={composerRef}
              disabled={locked}
              maxLength={MAX_INTERPRET_TEXT}
            />
          }
        />
      </div>
    </div>
  );
}

/** AI 대화 탭 인사. 말로 만들기가 닫혀 있으면 처음 · 다시 온 고객 모두 조건 인사 (docs/screens.md 5장 39번) */
function Greeting({
  returning,
  textToModel,
}: Readonly<{ returning: boolean; textToModel: boolean }>) {
  if (!textToModel) return <ConditionGreeting />;
  return returning ? <ReturningGreeting /> : <FirstGreeting />;
}

/**
 * 말로 만들기가 닫혀 있을 때(운영 빌드) 인사. 보낸 글은 조건으로만 쓰므로 3D 모델을 만들어 준다고 하지 않고,
 * 조건은 적지 않아도 된다고 알린다. AI가 채우는 건 글을 적었을 때뿐이라 '적어주시면'으로 조건을 붙인다
 */
function ConditionGreeting() {
  return (
    <ChatCard title="원하는 조건을 적어주세요">
      <p className="text-foreground">
        <Sentences text="적어주시면 파일을 올린 뒤 ‘제작 조건’ 탭을 AI가 채워드려요. 조건 없이 파일만 올려도 돼요." />
      </p>
    </ChatCard>
  );
}

/** 처음 온 고객 인사 (말로 만들기가 열려 있을 때, 와이어프레임 v1.1 QuoteNewEmpty) */
function FirstGreeting() {
  return (
    <>
      <ChatCard title="무엇을 만들어 볼까요?">
        {/* 두 문장이라 문장마다 줄을 바꾼다 (Sentences와 같은 방식, docs/screens.md 2장) */}
        <p className="text-foreground">
          만들고 싶은 걸 말로 적어주시면 3D 모델로 만들어드려요. <br />
          <strong className="font-semibold">피규어 · 키링 · 소품</strong>처럼
          모양이 중요한 물건에 잘 맞아요.
        </p>
        <ChatNote>치수가 정확해야 하는 부품은 파일로 올려주세요.</ChatNote>
      </ChatCard>
      {/* 조건 예시는 바로 아래 예시 칩이 보여 주므로 여기서는 되풀이하지 않는다 */}
      <ChatCard tone="quiet">
        <p className="text-muted-foreground">
          <Sentences text="파일을 올렸다면 원하는 조건도 여기에 적어주세요. ‘제작 조건’ 탭을 AI가 채워드려요." />
        </p>
      </ChatCard>
    </>
  );
}

/** 다시 온 고객 인사 (말로 만들기가 열려 있을 때, 와이어프레임 v1.1 QuoteNewEmptyBack). 최근 견적 카드 아래에 둔다 */
function ReturningGreeting() {
  return (
    <ChatCard title="새로 만들 것도 말해주세요">
      <p className="text-foreground">
        <Sentences text="파일을 올리거나, 만들고 싶은 모양을 적어주세요. 피규어 · 키링 · 소품에 잘 맞아요. 치수가 정확해야 하는 부품은 파일로 올려주세요." />
      </p>
    </ChatCard>
  );
}

/**
 * 모델 없이 보낸 글에 대한 답. 파일을 올리면 이 글로 조건을 채운다 (docs/screens.md 5장 37번).
 * '준비 중'은 쓰지 않는다. 말로 만들기가 연결되면 모양 글은 그쪽이 받고, 조건 글에는 이 답이 그대로 맞는다
 */
function HeldNotesReply() {
  return <ChatCard title="파일을 올리면 이 글로 조건을 채워드려요" />;
}

/**
 * 모델이 없을 때 제작 조건 탭: 무엇을 채울지 흐린 4줄로 미리 보여 준다 (와이어프레임 v1.1 QuoteNewCondPreview).
 * 'AI가 채워요'는 제목에만 두고 줄마다 되풀이하지 않는다. 넓은 화면(1280 × 800)에서 한 칸에 다 들어간다 (docs/screens.md 5장 37번)
 */
function ConditionsPreview() {
  return (
    <div className="grid gap-4">
      <div className="grid gap-1">
        <h2 className="text-title font-semibold">
          모델이 생기면 AI가 채워드려요
        </h2>
        <p className="text-label text-muted-foreground">
          아래 네 가지를 고르면 견적이 나와요.
        </p>
      </div>
      <ul className="grid gap-2">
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
      <ChatNote>조건을 미리 적어두셔도 돼요.</ChatNote>
    </div>
  );
}

type NextStepProps = {
  creating: boolean;
  createError: string | null;
  canSkipProblems: boolean;
  problemCount: number;
  onRetryCreate: () => void;
  onSkipProblems: () => void;
};

/** 파일 목록 아래 다음 할 일: 견적 만드는 중 · 만들기 실패 · 올리지 못한 파일 빼고 계속 */
function NextStep({
  creating,
  createError,
  canSkipProblems,
  problemCount,
  onRetryCreate,
  onSkipProblems,
}: Readonly<NextStepProps>) {
  if (creating) {
    // 같은 문구를 위의 상태 영역이 읽어 주므로 여기서는 숨긴다
    return (
      <p
        aria-hidden="true"
        className="flex items-center gap-2 text-label text-muted-foreground"
      >
        <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
        견적을 만드는 중이에요
      </p>
    );
  }
  if (createError) {
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-3 rounded-card bg-danger-bg p-4"
      >
        <p className="flex items-start gap-1.5 text-label text-danger">
          <TriangleAlert
            className="mt-0.5 size-4 shrink-0"
            aria-hidden="true"
          />
          <Sentences text={createError} />
        </p>
        <Button onClick={onRetryCreate}>다시 시도</Button>
      </div>
    );
  }
  if (canSkipProblems) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-label text-muted-foreground">
          <Sentences
            text={`올리지 못한 파일이 ${problemCount}개 있어요. 빼거나 다시 올리면 나머지 파일로 계속할 수 있어요.`}
          />
        </p>
        <Button variant="primary" onClick={onSkipProblems}>
          올린 파일로 계속
        </Button>
      </div>
    );
  }
  return null;
}
