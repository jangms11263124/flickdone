'use client';

import { useId, useState, type ReactNode } from 'react';
import { ChatComposer } from '@/components/chat/chat-composer';
import { Button } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import { MAX_MODEL_TEXT, type ModelInterpretation } from '../api/contract';
import { joinTexts } from '../utils/sent-texts';

/** 하지 않는 요청의 이유 코드별 제목 (계약 3장 UNSUPPORTED, 안전 검사 거절은 S15P31D110-227에서 이름 확정) */
const UNSUPPORTED_TITLE: Record<string, string> = {
  // 색은 재질(그레이 · 화이트 · 투명)이나 후가공 도색(단색)으로 정한다 (S15P31D110-299)
  COLOR_IS_MATERIAL: '색은 도색으로 정해요',
  ORDER_OPTION: '조건은 제작 조건에서 골라요',
  CONTENT_REJECTED: '만들 수 없는 요청이에요',
  // 지금 모양을 고치는 중에 새로 만들기를 적었다. 서버 안내는 "새로 만들려면 지금 모양을 뺀 뒤 다시 적어 주세요." (S15P31D110-369)
  NEW_MODEL_NEEDS_RESET: '지금 모양을 고치는 중이에요',
};

const cardClassName =
  'grid gap-4 rounded-card border border-border bg-card p-4';

/**
 * 해석 결과가 만들기가 아닐 때의 AI 대화 카드 (BE 화면 흐름 문서 ② 분기, 와이어프레임에는 되물음 · 안전 거절이 없음).
 * - 되물음(NEEDS_CLARIFICATION): 질문 1~3개와 답 칸. 처음 글에 답을 덧붙여 다시 해석한다
 * - 하지 않는 요청(UNSUPPORTED): 이유별 제목과 안내. 색 · 조건 요청이면 제작 조건으로 보낸다.
 *   고치는 중에 새로 만들기를 적었으면 '새로운 모델 만들기'(빼기 확인 창)를 둔다(S15P31D110-369).
 *   안전 검사 거절도 여기로 와서 버튼 없이 안내만 둔다
 * 글을 고치려면 아래 입력창에 쓴다('글 고치기' 없음)
 * 카드 틀은 02 공통 부품이 오면 그것으로 바꾼다 (S15P31D110-236)
 */
export function GenReply({
  interpretation,
  text,
  onAnswer,
  answering = false,
  onOpenConditions,
  onStartOver,
}: Readonly<{
  interpretation: ModelInterpretation;
  /** 처음 보낸 글. 답을 덧붙인 길이를 본다 */
  text: string;
  onAnswer: (reply: string) => void;
  answering?: boolean;
  /**
   * 색 · 조건 요청일 때 제작 조건 탭으로 보낸다 (02 탭이 붙으면 S15P31D110-236에서 잇는다).
   * 색은 그 탭의 재질 · 후가공(도색)에서 정한다
   */
  onOpenConditions?: () => void;
  /**
   * 고치는 중에 새로 만들기를 적었을 때(`NEW_MODEL_NEEDS_RESET`) 지금 모양을 빼고 새로 쓰게 한다.
   * 화면이 빼기 확인 창을 연다. 없으면 안내만 둔다
   */
  onStartOver?: () => void;
}>) {
  if (interpretation.kind === 'NEEDS_CLARIFICATION') {
    return (
      <ClarifyCard
        questions={interpretation.questionsKo}
        text={text}
        onAnswer={onAnswer}
        answering={answering}
      />
    );
  }
  const warning = interpretation.warnings[0];
  const code = warning?.code ?? '';
  const toConditions =
    onOpenConditions &&
    (code === 'COLOR_IS_MATERIAL' || code === 'ORDER_OPTION');
  const startOver = onStartOver && code === 'NEW_MODEL_NEEDS_RESET';
  // 이유 안내는 서버 고정 문구를 그대로 쓴다 (색 · 조건 · 안전 거절, S15P31D110-299)
  const body = warning?.message;
  return (
    <ReplyFrame title={UNSUPPORTED_TITLE[code] ?? '만들 모양을 적어주세요'}>
      {body && (
        <p className="text-label text-muted-foreground">
          <Sentences text={body} />
        </p>
      )}
      {toConditions && (
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => onOpenConditions?.()}>
            {code === 'COLOR_IS_MATERIAL'
              ? '제작 조건에서 도색 보기'
              : '제작 조건 보기'}
          </Button>
        </div>
      )}
      {startOver && (
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => onStartOver()}>새로운 모델 만들기</Button>
        </div>
      )}
    </ReplyFrame>
  );
}

function ReplyFrame({
  title,
  children,
}: Readonly<{ title: string; children: ReactNode }>) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className={cardClassName}>
      <h3 id={titleId} className="text-title font-semibold">
        {title}
      </h3>
      {children}
    </section>
  );
}

/**
 * 되물음: 질문 목록과 답 칸. 답 칸은 아래 입력창과 같은 부품이라 키도 같다
 * (Enter · Ctrl/⌘+Enter 보내기, Shift+Enter 줄바꿈, 보낼 답이 있을 때만 보내기 버튼, docs/screens.md 5장 105번)
 */
function ClarifyCard({
  questions,
  text,
  onAnswer,
  answering,
}: Readonly<{
  questions: string[];
  text: string;
  onAnswer: (reply: string) => void;
  answering: boolean;
}>) {
  const [reply, setReply] = useState('');
  const [error, setError] = useState<string | null>(null);
  // 같은 질문이 두 번 와도 한 번만 보인다 (목록 key가 겹치지 않게)
  const unique = [...new Set(questions)];
  const send = (answer: string) => {
    // 처음 글에 덧붙여 보내므로 합친 길이를 본다
    if (joinTexts([text, answer]).length > MAX_MODEL_TEXT) {
      setError('답을 더 짧게 써주세요');
      return;
    }
    onAnswer(answer);
  };
  return (
    <ReplyFrame title="조금 더 알려주세요">
      <ul className="grid list-disc gap-1 pl-5 text-label">
        {unique.map((question) => (
          <li key={question}>
            <Sentences text={question} />
          </li>
        ))}
      </ul>
      <ChatComposer
        label="답"
        placeholder="예: 하얀 고양이, 앉아 있는 모습으로 해주세요"
        keyHint
        value={reply}
        onValueChange={(next) => {
          setReply(next);
          setError(null);
        }}
        onSend={send}
        error={error}
        sending={answering}
      />
    </ReplyFrame>
  );
}
