'use client';

import { useRef, useState } from 'react';
import {
  NETWORK_ERROR,
  UNEXPECTED_RESPONSE,
  createIdempotencyKey,
  isApiError,
} from '@/lib/api';
import { MAX_MODEL_TEXT, type ModelInterpretation } from '../api/contract';
import {
  createModelJob,
  fetchActiveModelJob,
  interpretModelText,
  type ModelJob,
  type ModelJobCreate,
} from '../api/model-jobs-api';
import {
  createJobErrorMessage,
  interpretErrorMessage,
} from '../utils/job-messages';
import { draftFromJob, type GenDraft } from '../utils/plan-draft';
import { useModelJob } from './use-model-job';

/**
 * 말로 만들기 흐름: 글 해석 → 확인 카드(GenConfirm) → 접수 → 대기 · 만드는 중 · 결과 · 실패.
 * - reply: 되물음(NEEDS_CLARIFICATION) · 하지 않는 요청(UNSUPPORTED)이라 대화에 답만 보인다
 * - job: 접수한 작업. 진행은 useModelJob이 변경 신호로 따라간다
 */
export type TextToModelStep =
  | { step: 'idle' }
  | { step: 'interpreting'; text: string }
  | { step: 'reply'; text: string; interpretation: ModelInterpretation }
  | {
      step: 'confirm';
      text: string;
      interpretation: ModelInterpretation;
      /** 그만두거나 치수 때문에 실패한 뒤 돌아왔으면 그때 고른 값 */
      draft?: GenDraft;
    }
  | {
      step: 'job';
      jobId: string;
      /** 되찾은 작업(resume)이면 글 · 해석이 없다 */
      text?: string;
      interpretation?: ModelInterpretation;
    };

const CONFIRMABLE = new Set(['GENERATE', 'SHAPE_EDIT', 'PRECISE_EDIT']);

/** 이 화면이 보낸 작업인지 알아보는 표시. 서버가 계획을 다시 만들어 돌려주므로 문장 · 원본 파일만 견준다 */
function signature(
  plan: ModelJobCreate['plan'],
  sourceFileId?: string | null,
): string {
  return `${plan.generative?.promptEn ?? ''}|${sourceFileId ?? ''}`;
}

/** 접수 결과를 모르는 실패: 응답을 놓쳤거나(연결 · 알 수 없는 응답) 이미 진행 중인 작업이 있다 */
function outcomeUnknown(error: unknown) {
  return (
    isApiError(error, NETWORK_ERROR) ||
    isApiError(error, UNEXPECTED_RESPONSE) ||
    isApiError(error, 'MODEL_JOB_IN_PROGRESS')
  );
}

/** 실패한 작업을 같은 계획으로 다시 접수하는 본문 (계약 7.2 retryable: 새 작업, 새 키) */
function retryBody(job: ModelJob): ModelJobCreate {
  return {
    plan: job.plan,
    output: job.output,
    ...(job.sourceFileId ? { sourceFileId: job.sourceFileId } : {}),
  };
}

export function useTextToModel({
  sourceFileId,
}: { sourceFileId?: string } = {}) {
  const [state, setState] = useState<TextToModelStep>({ step: 'idle' });
  const [created, setCreated] = useState<ModelJob | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [interpretError, setInterpretError] = useState<string | null>(null);
  // 같은 본문을 다시 보낼 때는 같은 키를 써야 응답을 놓쳤어도 같은 작업을 돌려받는다 (계약 6.3)
  const pendingKey = useRef<{ body: string; key: string } | null>(null);
  // 이 확인 카드에서 보낸 접수들. 진행 중인 작업이 이 중 하나면 놓친 응답으로 보고 되찾는다
  const sent = useRef(new Set<string>());
  // 같은 틱에 두 번 불려도 한 번만 보낸다 (렌더 때의 상태로는 막지 못함)
  const busy = useRef({ interpreting: false, creating: false });
  const tracked = useModelJob(
    state.step === 'job' ? state.jobId : null,
    created,
  );

  const keyFor = (body: ModelJobCreate) => {
    const json = JSON.stringify(body);
    if (pendingKey.current?.body !== json) {
      pendingKey.current = { body: json, key: createIdempotencyKey() };
    }
    return pendingKey.current.key;
  };

  const submit = async (
    body: ModelJobCreate,
    next: Omit<Extract<TextToModelStep, { step: 'job' }>, 'step' | 'jobId'>,
  ) => {
    if (busy.current.creating) return false;
    busy.current.creating = true;
    setCreating(true);
    setCreateError(null);
    const enter = (job: ModelJob, context: typeof next = next) => {
      pendingKey.current = null;
      sent.current.clear();
      setCreated(job);
      setState({ step: 'job', jobId: job.jobId, ...context });
      return true;
    };
    sent.current.add(signature(body.plan, body.sourceFileId));
    try {
      return enter(await createModelJob(body, keyFor(body)));
    } catch (error) {
      // 응답을 놓쳤거나 이미 진행 중인 작업이 있으면 그 작업으로 간다 (고객당 1건, 계약 6.3 · BE 화면 흐름 문서 ④).
      // 이 카드에서 보낸 작업이면 글 · 해석을 이어 붙이고, 다른 작업이면 그 작업만 보인다
      if (outcomeUnknown(error)) {
        const active = await fetchActiveModelJob().catch(() => null);
        if (active) {
          const ours = sent.current.has(
            signature(active.plan, active.sourceFileId),
          );
          return enter(active, ours ? next : {});
        }
      }
      setCreateError(createJobErrorMessage(error));
      return false;
    } finally {
      busy.current.creating = false;
      setCreating(false);
    }
  };

  /**
   * 글을 해석한다. 해석 API(계약 8장 제안)는 개발 스위치를 켰을 때만 부른다.
   * 실패하면 보던 카드(확인 · 되물음)로 돌아가 고른 값 · 처음 글을 잃지 않게 한다
   */
  const interpret = async (text: string): Promise<boolean> => {
    if (busy.current.interpreting) return false;
    busy.current.interpreting = true;
    const before = state;
    setState({ step: 'interpreting', text });
    setInterpretError(null);
    setCreateError(null);
    sent.current.clear();
    try {
      const interpretation = await interpretModelText({
        text,
        sourceFileId: sourceFileId ?? null,
      });
      setState({
        step: CONFIRMABLE.has(interpretation.kind) ? 'confirm' : 'reply',
        text,
        interpretation,
      });
      return true;
    } catch (error) {
      setInterpretError(interpretErrorMessage(error));
      setState(before.step === 'interpreting' ? { step: 'idle' } : before);
      return false;
    } finally {
      busy.current.interpreting = false;
    }
  };

  /** 작업에서 확인 카드로 돌아간다. 고객이 고른 값을 되살리고, 해석이 없으면(되찾은 작업) 처음으로 */
  const backToConfirm = () => {
    if (state.step !== 'job') return;
    const { text, interpretation } = state;
    const job = tracked.job;
    // 실패 카드의 '다시 만들기' 접수 실패 문구가 확인 카드에 남지 않게 한다
    setCreateError(null);
    setState(
      text !== undefined && interpretation
        ? {
            step: 'confirm',
            text,
            interpretation,
            draft: job ? draftFromJob(job, interpretation) : undefined,
          }
        : { step: 'idle' },
    );
  };

  return {
    state,
    /** 접수한 작업의 상태 · 그만 만들기 */
    tracked,
    interpretError,
    creating,
    createError,
    interpret,

    /**
     * 처음 글에 더 쓴 글을 덧붙여 다시 해석한다: 되물음의 답, 확인 카드를 본 뒤 입력창에 쓴 "더 바꿀 점" (BE 화면 흐름 문서 ②).
     * 카드에 '글 고치기'를 두지 않고 입력창으로 고친다. 합친 글이 500자를 넘으면 보내지 않고 오류만 보인다
     */
    appendText(more: string): Promise<boolean> {
      if (state.step !== 'reply' && state.step !== 'confirm') {
        return Promise.resolve(false);
      }
      const text = `${state.text} ${more.trim()}`;
      if (text.length > MAX_MODEL_TEXT) {
        setInterpretError('글을 더 짧게 써주세요.');
        return Promise.resolve(false);
      }
      return interpret(text);
    },

    /** 확인 카드의 '이대로 만들기'. 올린 파일을 고치면 그 파일을 여기서 붙인다(새로 만들기는 보내지 않음) */
    confirm(body: ModelJobCreate) {
      if (state.step !== 'confirm') return Promise.resolve(false);
      const { text, interpretation } = state;
      const edit = body.plan.generative?.mode !== 'GENERATE';
      return submit(edit && sourceFileId ? { ...body, sourceFileId } : body, {
        text,
        interpretation,
      });
    },

    /** 실패 카드의 '다시 만들기': 같은 계획으로 새 작업 */
    retry() {
      const job = tracked.job;
      if (state.step !== 'job' || !job) return Promise.resolve(false);
      const { text, interpretation } = state;
      return submit(
        {
          ...retryBody(job),
          ...(interpretation && {
            interpretationId: interpretation.interpretationId,
          }),
        },
        { text, interpretation },
      );
    },

    /** 치수 때문에 실패한 작업의 '수치 고치기': 고른 값이 그대로 있는 확인 카드로 돌아간다 */
    editValues: backToConfirm,

    /** '그만 만들기': 취소되면 고른 값이 그대로 있는 확인 카드로 돌아간다(해석이 없으면 처음으로) */
    async cancel(): Promise<boolean> {
      const canceled = await tracked.cancel();
      if (canceled) backToConfirm();
      return canceled;
    },

    /** 진행 중인 작업을 되찾아 이어서 보인다 (GET /model-jobs/active 등) */
    resume(job: ModelJob) {
      setCreated(job);
      setState({ step: 'job', jobId: job.jobId });
    },
  };
}

export type TextToModel = ReturnType<typeof useTextToModel>;
