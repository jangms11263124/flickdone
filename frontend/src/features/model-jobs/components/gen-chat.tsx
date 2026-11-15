'use client';

import { Fragment } from 'react';
import { LoaderCircle } from 'lucide-react';
import { ChatBubble, ChatCard } from '@/components/chat/chat-message';
import { Sentences } from '@/components/ui/sentences';
import type { ModelInterpretation } from '../api/contract';
import type { ModelJob } from '../api/model-jobs-api';
import type { TextToModel } from '../hooks/use-text-to-model';
import { isConditionText } from '../utils/job-messages';
import { sentTexts } from '../utils/sent-texts';
import { jobPhase } from '../utils/job-progress';
import { versionName } from '../utils/model-versions';
import {
  draftFromJob,
  draftSpec,
  isDraftEdited,
  jobSpecLine,
} from '../utils/plan-draft';
import { EditedSummary, GenConfirm } from './gen-confirm';
import { GenReply } from './gen-reply';
import { GenResultCard } from './gen-result-card';
import { ModelJobPanel } from './model-job-panel';
import { PreciseValues } from './precise-values';

/** '이 모양으로 진행' (useAcceptModelJob). 견적이 아직 없는 첫 화면은 넘기지 않는다 */
type Proceed = {
  proceed: (jobId: string) => void;
  accepting: boolean;
  error: string | null;
  inFooter?: boolean;
};

/**
 * 02 AI 대화 탭의 말로 만들기 대화 (와이어프레임 GenConfirm · GenResult 오른쪽, S15P31D110-236).
 * 02 공통 부품(말풍선 · 카드)을 쓰고 ChatLog 안에 넣는다. 고객 글은 말풍선, AI 답은 카드다.
 * - 다 만든 모양마다 그 모양을 만든 글과 결과 카드가 쌓인다. 버튼은 마지막 카드에만 있다(5장 41번)
 * - 그 아래 지금 하는 일: 읽는 중 · 되물음 · 하지 않는 요청(GenReply) · 확인 카드(GenConfirm, 수치 고치기면 PreciseValues) ·
 *   만드는 중 · 실패(진행 카드 ModelJobPanel. 미리보기 칸은 로딩만, 2차 QA 32번)
 * 글을 고치려면 아래 입력창에 쓴다('글 고치기' 없음)
 */
export function GenChat({
  flow,
  proceed,
  onOpenConditions,
  onStartOver,
  heldConditions = false,
}: Readonly<{
  flow: TextToModel;
  proceed?: Proceed;
  /** 색 · 조건 요청이면 제작 조건 탭으로 */
  onOpenConditions?: () => void;
  /** 고치는 중에 새로 만들기를 적었으면 지금 모양을 빼고 새로 쓴다(GenReply '새로운 모델 만들기', S15P31D110-369) */
  onStartOver?: () => void;
  /**
   * 조건 글(색 · 조건 요청)을 화면이 조건 글로 들고 있는지. 모델이 없는 첫 화면은 그 글을 견적 요청 글로 넘기고
   * 따로 답하므로 여기서는 그 글과 답을 그리지 않는다
   */
  heldConditions?: boolean;
}>) {
  const { state, tracked, versions, selected } = flow;
  const job = state.step === 'job' ? tracked.job : null;
  const phase = job ? jobPhase(job) : null;
  const making = phase === 'queued' || phase === 'running';
  const subjectKo = versions[0]?.interpretation?.subjectKo;
  // 다 만들어 모양 목록에 들어간 작업의 글은 결과 카드 위에 이미 있다
  const finished =
    state.step === 'job' && versions.some((v) => v.job.jobId === state.jobId);
  const held =
    heldConditions &&
    state.step === 'reply' &&
    isConditionText(state.interpretation);
  // 덧붙여 다시 해석한 글도 보낸 차례대로 말풍선을 나눈다 (sentTexts)
  const pendingTexts =
    state.step !== 'idle' && !finished && !held && state.text
      ? sentTexts(state.text, state.parts)
      : [];
  const interpretation =
    'interpretation' in state ? state.interpretation : undefined;

  return (
    <>
      {versions.map((version, index) => (
        <Fragment key={version.job.jobId}>
          {version.text && (
            <Bubbles texts={sentTexts(version.text, version.parts)} />
          )}
          {version.interpretation && (
            <ConfirmedSummary
              job={version.job}
              interpretation={version.interpretation}
            />
          )}
          <GenResultCard
            versions={versions}
            index={index}
            selected={selected}
            onSelect={flow.select}
            onProceed={proceed?.proceed}
            showProceed={!proceed?.inFooter}
            proceeding={proceed?.accepting}
            proceedError={proceed?.error}
            // 다른 모양을 만드는 동안은 진행하지 않는다(다 만들면 고른 모양이 바뀐다)
            locked={making || state.step === 'interpreting'}
            subjectKo={subjectKo}
          />
        </Fragment>
      ))}

      <Bubbles texts={pendingTexts} />

      {state.step === 'interpreting' && (
        <ChatCard>
          <p className="flex items-center gap-2 text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
            AI가 글을 읽고 있어요
          </p>
        </ChatCard>
      )}

      {state.step === 'reply' && !held && (
        <GenReply
          interpretation={state.interpretation}
          onOpenConditions={onOpenConditions}
          onStartOver={onStartOver}
        />
      )}

      {state.step === 'confirm' &&
        (flow.preciseValues ? (
          <PreciseValues
            key={state.from?.jobId ?? state.interpretation.interpretationId}
            operations={
              state.from?.plan.operations ??
              state.interpretation.plan?.operations ??
              []
            }
            failure={state.from?.failure ?? null}
            sourceName={
              state.base === undefined ? undefined : versionName(state.base)
            }
            interpretationId={state.interpretation.interpretationId}
            onConfirm={(body) => void flow.confirm(body)}
            submitting={flow.creating}
            error={flow.createError}
          />
        ) : (
          <GenConfirm
            key={state.interpretation.interpretationId}
            interpretation={state.interpretation}
            startDraft={state.draft}
            sourceName={
              state.base === undefined ? undefined : versionName(state.base)
            }
            onConfirm={(body) => void flow.confirm(body)}
            submitting={flow.creating}
            error={flow.createError}
          />
        ))}

      {/* 만드는 동안 · 실패는 대화에 진행 카드(진행 막대 · 그만 만들기 · 까닭 · 다시 만들기)를 둔다.
          미리보기 칸은 ○ → △ → □ 로딩만 보인다 (2차 QA 32번). 그만두면 확인 카드로 돌아가 이 카드가 사라진다 */}
      {state.step === 'job' && !finished && (
        // 대화(role="log")가 1초마다 바뀌는 경과 시간을 읽지 않게 끈다. 단계가 바뀌면 카드 안 상태 영역이 한 줄로 알린다
        <div className="grid gap-2" aria-live="off" data-gen-job-panel="">
          {job && interpretation && (
            <ConfirmedSummary job={job} interpretation={interpretation} />
          )}
          {job && (
            <p className="text-label text-muted-foreground">
              {jobSpecLine(job, interpretation?.subjectKo)}
            </p>
          )}
          <ModelJobPanel
            job={job}
            loadError={tracked.error}
            onReload={tracked.retry}
            onCancel={() => void flow.cancel()}
            canceling={tracked.canceling}
            cancelError={tracked.cancelError}
            onRetry={() => void flow.retry()}
            retrying={flow.creating}
            retryError={flow.createError}
            onEditValues={interpretation ? flow.editValues : undefined}
          />
        </div>
      )}

      {/* 글 해석 실패 · 만드는 동안 보냄 · 해석과 맞지 않아 처음으로 돌아옴. 다시 보내면 지운다 */}
      {flow.interpretError && (
        <p role="alert" className="text-label text-danger">
          <Sentences text={flow.interpretError} />
        </p>
      )}
    </>
  );
}

/**
 * 접수한 뒤에도 대화에 남기는 AI 확인 글 (4차 QA 18번). 확인 카드('이렇게 만들게요')는 '이대로 만들기'를 누르면 진행 카드로
 * 바뀌어, 무엇을 만들기로 했는지가 대화에서 사라졌다. 값을 고쳐 접수했으면 AI 문장의 숫자가 맞지 않아 확인 카드처럼 고친 값으로 다시 쓴다
 */
function ConfirmedSummary({
  job,
  interpretation,
}: Readonly<{
  job: Pick<ModelJob, 'plan' | 'output'>;
  interpretation: ModelInterpretation;
}>) {
  const draft = draftFromJob(job, interpretation);
  const spec = draftSpec(draft, interpretation);
  const edited =
    isDraftEdited(draft, interpretation) && Object.values(spec).some(Boolean);
  return (
    <ChatCard title="이렇게 만들게요">
      <p className="text-label text-pretty">
        {edited ? (
          <EditedSummary spec={spec} />
        ) : (
          <Sentences text={interpretation.summaryKo} />
        )}
      </p>
    </ChatCard>
  );
}

/** 고객이 보낸 글들. 같은 글을 두 번 보낼 수 있어 보낸 차례를 키에 넣는다(차례는 바뀌지 않고 뒤에 붙기만 한다) */
function Bubbles({ texts }: Readonly<{ texts: readonly string[] }>) {
  return texts.map((text, index) => (
    <ChatBubble key={`${index}:${text}`}>{text}</ChatBubble>
  ));
}
