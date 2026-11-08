'use client';

import { useId, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Sentences } from '@/components/ui/sentences';
import { Textarea } from '@/components/ui/textarea';
import { MAX_MODEL_TEXT, type ModelInterpretation } from '../api/contract';

/** 하지 않는 요청의 이유 코드별 제목 (계약 3장 UNSUPPORTED, 안전 검사 거절은 S15P31D110-227에서 이름 확정) */
const UNSUPPORTED_TITLE: Record<string, string> = {
  COLOR_IS_MATERIAL: '색은 재질에서 골라요',
  ORDER_OPTION: '조건은 제작 조건에서 골라요',
  CONTENT_REJECTED: '만들 수 없는 요청이에요',
};

/** 와이어프레임 EditUploaded "색은 재질에서 골라요" 카드 문구. 나머지 이유는 서버 문구를 그대로 쓴다 */
const COLOR_BODY =
  '출력물은 한 가지 색 레진으로 만들어요. 모양은 말로 고칠 수 있고, 색은 재질을 고를 때 정해요.';

const cardClassName =
  'grid gap-4 rounded-card border border-border bg-card p-4';

/**
 * 해석 결과가 만들기가 아닐 때의 AI 대화 카드 (BE 화면 흐름 문서 ② 분기, 와이어프레임에는 되물음 · 안전 거절이 없음).
 * - 되물음(NEEDS_CLARIFICATION): 질문 1~3개와 답 칸. 처음 글에 답을 덧붙여 다시 해석한다
 * - 하지 않는 요청(UNSUPPORTED): 이유별 제목과 안내. 색 · 조건 요청이면 제작 조건으로 보낸다.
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
}: Readonly<{
  interpretation: ModelInterpretation;
  /** 처음 보낸 글. 답을 덧붙인 길이를 본다 */
  text: string;
  onAnswer: (reply: string) => void;
  answering?: boolean;
  /**
   * 색 · 조건 요청일 때 제작 조건 탭으로 보낸다 (02 탭이 붙으면 S15P31D110-236에서 잇는다).
   * 색 요청이면 'material'을 넘겨 재질 칸을 바로 보이게 한다 (와이어프레임 EditUploaded "제작 조건에서 재질 보기")
   */
  onOpenConditions?: (section?: 'material') => void;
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
  const body = code === 'COLOR_IS_MATERIAL' ? COLOR_BODY : warning?.message;
  return (
    <ReplyFrame title={UNSUPPORTED_TITLE[code] ?? '만들 모양을 적어주세요'}>
      {body && (
        <p className="text-label text-muted-foreground">
          <Sentences text={body} />
        </p>
      )}
      {toConditions && (
        <div className="flex flex-wrap gap-2">
          <Button
            onClick={() =>
              onOpenConditions?.(
                code === 'COLOR_IS_MATERIAL' ? 'material' : undefined,
              )
            }
          >
            {code === 'COLOR_IS_MATERIAL'
              ? '제작 조건에서 재질 보기'
              : '제작 조건 보기'}
          </Button>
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

/** 되물음: 질문 목록과 답 칸. 보낼 답이 있을 때만 '답 보내기'를 켠다 */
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
  const send = () => {
    // 처음 글에 덧붙여 보내므로 합친 길이를 본다
    if (`${text} ${reply.trim()}`.length > MAX_MODEL_TEXT) {
      setError('답을 더 짧게 써주세요');
      return;
    }
    onAnswer(reply);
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
      {/* 제출 단계 없이 버튼에서 막혀 포커스가 칸으로 가지 않으므로 오류를 바로 읽는다 (docs/ui-rules.md 10.4) */}
      <Field label="답" error={error ?? undefined} announceError>
        <Textarea
          value={reply}
          placeholder="예: 하얀 고양이, 앉아 있는 모습으로 해주세요"
          onChange={(event) => {
            setReply(event.currentTarget.value);
            setError(null);
          }}
          disabled={answering}
          className="min-h-16"
        />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          onClick={send}
          disabled={reply.trim() === ''}
          loading={answering}
          loadingText="보내는 중"
        >
          답 보내기
        </Button>
      </div>
    </ReplyFrame>
  );
}
