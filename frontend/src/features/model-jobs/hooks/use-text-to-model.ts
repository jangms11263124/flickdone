'use client';

import { useRef, useState } from 'react';
import {
  NETWORK_ERROR,
  UNEXPECTED_RESPONSE,
  createIdempotencyKey,
  isApiError,
} from '@/lib/api';
import {
  MAX_MODEL_TEXT,
  MAX_MODEL_MESSAGES,
  type ModelInterpretation,
  type ModelJobCreateBody,
} from '../api/contract';
import {
  createModelJob,
  fetchActiveModelJob,
  interpretModelText,
  isFinished,
  type ModelJob,
  type ModelJobCreate,
} from '../api/model-jobs-api';
import {
  createJobErrorMessage,
  interpretErrorMessage,
  isInterpretationMismatch,
} from '../utils/job-messages';
import type { GenRecord, GenRestore } from '../utils/gen-session';
import { joinTexts, sentTexts } from '../utils/sent-texts';
import {
  addVersion,
  hasResult,
  pickableVersions,
  type ModelVersion,
} from '../utils/model-versions';
import {
  createBody,
  draftFromJob,
  initialDraft,
  keyringKindOf,
  type GenDraft,
} from '../utils/plan-draft';
import { useModelJob } from './use-model-job';

/**
 * 말로 만들기 흐름: 글 해석 → 확인 카드(GenConfirm) → 접수 → 대기 · 만드는 중 · 결과 · 실패.
 * - reply: 되물음(NEEDS_CLARIFICATION) · 하지 않는 요청(UNSUPPORTED)이라 대화에 답만 보인다
 * - job: 접수한 작업. 진행은 useModelJob이 변경 신호로 따라간다
 * - base: 다 만든 모양을 말로 고치는 중이면 그 모양의 순서(versions). 새로 만들면 없다
 * - parts: text를 보낸 차례대로 나눈 글. 덧붙여 다시 해석해도 말풍선은 나눠 보인다(sentTexts). text는 parts를 띄어 이은 글이다
 */
export type TextToModelStep =
  | { step: 'idle' }
  | {
      step: 'interpreting';
      text: string;
      parts?: readonly string[];
      base?: number;
    }
  | {
      step: 'reply';
      text: string;
      parts?: readonly string[];
      interpretation: ModelInterpretation;
      base?: number;
    }
  | {
      step: 'confirm';
      text: string;
      parts?: readonly string[];
      interpretation: ModelInterpretation;
      /** 그만두거나 치수 때문에 실패한 뒤 돌아왔으면 그때 고른 값 */
      draft?: GenDraft;
      /**
       * 돌아온 작업(그만둔 · 실패한 작업). 수치 고치기 카드가 그 계획 · 실패한 칸으로 채운다.
       * 확인 단계 카드는 preciseValues면 PreciseValues, 아니면 GenConfirm (02 입구 연결 S15P31D110-236)
       */
      from?: ModelJob;
      base?: number;
    }
  | {
      step: 'job';
      jobId: string;
      /** 되찾은 작업(resume)이면 글 · 해석이 없다 */
      text?: string;
      parts?: readonly string[];
      interpretation?: ModelInterpretation;
      base?: number;
    };

type JobContext = Omit<
  Extract<TextToModelStep, { step: 'job' }>,
  'step' | 'jobId'
>;

const CONFIRMABLE = new Set(['GENERATE', 'SHAPE_EDIT', 'PRECISE_EDIT']);

/**
 * 입력창 글을 처음 글에 덧붙일 단계인지: 확인 카드를 본 뒤 더 쓴 글, 되물음의 답.
 * 하지 않는 요청(색 · 조건 · 거절) 뒤에 쓴 글은 새 요청이라 덧붙이지 않는다(덧붙이면 거절한 글까지 다시 읽는다)
 */
export function appendsToText(state: TextToModelStep): boolean {
  return (
    state.step === 'confirm' ||
    (state.step === 'reply' &&
      state.interpretation.kind === 'NEEDS_CLARIFICATION')
  );
}

/**
 * 칸 순서를 고정한 JSON. 같은 본문을 다른 길(바로 접수 · 수치 고치기 카드)로 만들어 칸 순서가 달라도 같은 글이 되게 한다
 */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      return item;
    }
    return Object.fromEntries(
      Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)),
    );
  });
}

/** 이 화면이 보낸 작업인지 알아보는 표시. 서버가 계획을 다시 만들어 돌려주므로 문장 · 원본만 견준다 */
function signature(
  plan: ModelJobCreate['plan'],
  source: { sourceFileId?: string | null; sourceJobId?: string | null },
): string {
  return `${plan.generative?.promptEn ?? ''}|${source.sourceFileId ?? ''}|${source.sourceJobId ?? ''}`;
}

/** 접수 결과를 모르는 실패: 응답을 놓쳤거나(연결 · 알 수 없는 응답) 이미 진행 중인 작업이 있다 */
function outcomeUnknown(error: unknown) {
  return (
    isApiError(error, NETWORK_ERROR) ||
    isApiError(error, UNEXPECTED_RESPONSE) ||
    isApiError(error, 'MODEL_JOB_IN_PROGRESS')
  );
}

/**
 * 놓친 접수로 되찾은 작업의 맥락. 이 화면이 보낸 작업이면 보낸 글 · 해석(next)을 이어 붙이고,
 * 다른 작업이면 그 작업만(고친 모양이면 바탕 모양과) 보인다
 */
function recoveredContext(
  active: ModelJob,
  sent: ReadonlySet<string>,
  next: JobContext,
  baseContext: (job: ModelJob) => JobContext,
): JobContext {
  return sent.has(signature(active.plan, active)) ? next : baseContext(active);
}

/** 보낼 글이 비었거나 너무 길거나 대화가 너무 길면 입력창에 보일 문구, 보낼 수 있으면 null */
function partsError(parts: readonly string[]): string | null {
  if (
    parts.some((part) => !part.trim() || part.trim().length > MAX_MODEL_TEXT)
  ) {
    return '한 번에 500자까지 보내주세요.';
  }
  if (parts.length > MAX_MODEL_MESSAGES) {
    return '대화가 길어졌어요. 새로 시작해 주세요.';
  }
  return null;
}

/** 해석 요청 글: 마지막에 보낸 글과, 덧붙여 보냈으면 그 앞의 글들 */
function interpretRequest(text: string, parts: readonly string[]) {
  return {
    text: parts.at(-1)?.trim() ?? text.trim(),
    ...(parts.length > 1 && {
      previousTexts: parts.slice(0, -1).map((part) => part.trim()),
    }),
  };
}

/**
 * 실패한 작업을 같은 계획으로 다시 접수하는 본문 (계약 7.2 retryable: 새 작업, 새 키).
 * 고친 모양의 원본 작업은 조회 응답에 없을 수 있어(BE 요청 제안) 바탕 모양의 작업으로 채운다
 */
function retryBody(job: ModelJob, baseJobId?: string): ModelJobCreateBody {
  const sourceJobId = job.sourceJobId ?? baseJobId;
  return {
    plan: job.plan,
    output: job.output,
    ...(job.sourceFileId ? { sourceFileId: job.sourceFileId } : {}),
    ...(sourceJobId && job.kind !== 'GENERATE' ? { sourceJobId } : {}),
  };
}

export function useTextToModel({
  sourceFileId,
  preciseWithoutConfirm = false,
  restore,
}: {
  sourceFileId?: string;
  /**
   * 이 탭에 적어 둔 말로 만들기(gen-session)를 되살린 것. 처음 그릴 때만 쓴다.
   * 새로고침 · /quote/new에서 '이대로 만들기' 뒤 견적 화면으로 넘어올 때 (S15P31D110-236)
   */
  restore?: GenRestore;
  /**
   * 정밀 편집(PRECISE_EDIT)은 확인 카드 없이 바로 접수한다 (올린 파일 고치기, 와이어프레임 EditUploaded, S15P31D110-235).
   * 접수가 안 되면 수치 고치기 카드(preciseValues)로 남아 다시 보낸다
   */
  preciseWithoutConfirm?: boolean;
} = {}) {
  const [state, setState] = useState<TextToModelStep>(() =>
    restore?.job
      ? {
          step: 'job',
          jobId: restore.job.job.jobId,
          text: restore.job.text,
          parts: restore.job.parts,
          interpretation: restore.job.interpretation,
          base: restore.job.base,
        }
      : { step: 'idle' },
  );
  const [created, setCreated] = useState<ModelJob | null>(
    () => restore?.job?.job ?? null,
  );
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [interpretError, setInterpretError] = useState<string | null>(null);
  // 다 만든 모양들(처음 모양 · 수정 N)과 모델 칸에서 고른 모양. 화면에 있는 동안만 들고 있다
  const [versions, setVersions] = useState<readonly ModelVersion[]>(
    () => restore?.versions ?? [],
  );
  const [selected, setSelected] = useState(() => restore?.selected ?? 0);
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

  // 작업을 다 만들면 모양 목록 끝에 붙이고 그 모양을 고른다 (렌더 중 상태 맞추기).
  // 새로 만든 모양(GENERATE)은 앞 모양을 고친 것이 아니라 바탕이 없다(다시 만들기 원본 · 고리 여부에 쓰지 않음)
  const finished = state.step === 'job' ? tracked.job : null;
  if (
    state.step === 'job' &&
    finished &&
    hasResult(finished) &&
    !versions.some((v) => v.job.jobId === finished.jobId)
  ) {
    const base =
      finished.kind !== 'GENERATE' &&
      state.base !== undefined &&
      state.base < versions.length
        ? state.base
        : null;
    setVersions(
      addVersion(versions, {
        job: finished,
        text: state.text,
        parts: state.parts,
        interpretation: state.interpretation,
        base,
      }),
    );
    setSelected(versions.length);
  }

  /** 되찾은 작업이 다 만든 모양을 고친 것이면 그 모양을 바탕으로 (다시 만들기 원본 · 고리 여부) */
  const baseContext = (job: ModelJob): JobContext => {
    const base = job.sourceJobId
      ? versions.findIndex((v) => v.job.jobId === job.sourceJobId)
      : -1;
    return base >= 0 ? { base } : {};
  };

  const keyFor = (body: ModelJobCreateBody) => {
    const json = stableJson(body);
    if (pendingKey.current?.body !== json) {
      pendingKey.current = { body: json, key: createIdempotencyKey() };
    }
    return pendingKey.current.key;
  };

  /**
   * 고치는 원본을 붙인다: 다 만든 모양을 고치면 그 작업(sourceJobId, 계약 8.2 · -178), 아니면 올린 파일.
   * 새로 만들기는 원본을 보내지 않는다(undefined 칸은 보내지 않는다)
   */
  const withSource = (
    body: ModelJobCreate,
    base: number | undefined,
  ): ModelJobCreateBody => {
    if (body.plan.generative?.mode === 'GENERATE') return body;
    const version = base === undefined ? undefined : versions[base];
    if (version) {
      return {
        ...body,
        sourceFileId: undefined,
        sourceJobId: version.job.jobId,
      };
    }
    return sourceFileId ? { ...body, sourceFileId } : body;
  };

  /**
   * 접수한다. 결과: entered(작업으로 감) · failed(접수 실패 문구) · restart(해석과 맞지 않아 처음 입력으로 돌아감).
   * fromInterpret: 해석 바로 뒤에 접수하는 정밀 편집(preciseWithoutConfirm)이라 해석 중이어도 그 해석의 접수다
   */
  const submitJob = async (
    body: ModelJobCreateBody,
    next: JobContext,
    fromInterpret = false,
  ): Promise<'entered' | 'failed' | 'restart'> => {
    if (busy.current.creating) return 'failed';
    busy.current.creating = true;
    setCreating(true);
    setCreateError(null);
    const enter = (job: ModelJob, context: JobContext = next) => {
      pendingKey.current = null;
      sent.current.clear();
      setCreated(job);
      setState({ step: 'job', jobId: job.jobId, ...context });
      return 'entered' as const;
    };
    sent.current.add(signature(body.plan, body));
    // 조회 응답에 원본 작업(sourceJobId, -178)이 비어 있어도 놓친 접수를 알아보게 한다
    if (body.sourceJobId) {
      sent.current.add(
        signature(body.plan, { sourceFileId: body.sourceFileId }),
      );
    }
    try {
      return enter(await createModelJob(body, keyFor(body)));
    } catch (error) {
      // 응답을 놓쳤거나 이미 진행 중인 작업이 있으면 그 작업으로 간다 (고객당 1건, 계약 6.3 · BE 화면 흐름 문서 ④).
      // 이 카드에서 보낸 작업이면 글 · 해석을 이어 붙이고, 다른 작업이면 그 작업만(고친 모양이면 바탕 모양과) 보인다
      if (outcomeUnknown(error)) {
        const active = await fetchActiveModelJob().catch(() => null);
        if (active) {
          return enter(
            active,
            recoveredContext(active, sent.current, next, baseContext),
          );
        }
      }
      // 받은 해석과 맞지 않으면(S15P31D110-258) 확인 카드 값을 고치거나 다시 만들어도 풀리지 않는다.
      // 처음 입력으로 돌아가 입력창에 안내를 보이고, 다시 보낸 글은 새로 해석한다(다 만든 모양이 있으면 고른 모양을 고친다).
      // 기다리는 동안 입력창 글로 새로 해석하고 있으면 그 해석(새 해석 ID)이 이어받으니 건드리지 않는다
      if (isInterpretationMismatch(error)) {
        if (busy.current.interpreting && !fromInterpret) return 'failed';
        setState({ step: 'idle' });
        setInterpretError(createJobErrorMessage(error));
        return 'restart';
      }
      setCreateError(
        createJobErrorMessage(
          error,
          !body.plan.generative,
          keyringKindOf(body.plan.operations) === 'LOOP',
        ),
      );
      return 'failed';
    } finally {
      busy.current.creating = false;
      setCreating(false);
    }
  };

  const submit = async (body: ModelJobCreateBody, next: JobContext) =>
    (await submitJob(body, next)) === 'entered';

  /**
   * 글을 해석한다.
   * base가 있으면 그 모양을 원본으로 고친다(sourceJobId, 계약 8.2 · -178), 없으면 올린 파일(있으면) 또는 새로 만들기.
   * 실패하면 보던 카드(확인 · 되물음)로 돌아가 고른 값 · 처음 글을 잃지 않게 한다
   */
  const run = async (
    text: string,
    base?: number,
    parts: readonly string[] = [text],
  ): Promise<boolean> => {
    if (busy.current.interpreting) return false;
    const invalid = partsError(parts);
    if (invalid) {
      setInterpretError(invalid);
      return false;
    }
    // 만드는 동안 해석으로 넘어가면 그 작업을 더는 따라가지 않는다(다 만들어도 모양 목록에 붙지 않음)
    // 불러오지 못한 작업(없어짐 등)은 따라갈 수 없으니 막지 않는다
    if (
      state.step === 'job' &&
      !tracked.error &&
      !(tracked.job && isFinished(tracked.job))
    ) {
      setInterpretError('다 만든 뒤 다시 보내주세요.');
      return false;
    }
    busy.current.interpreting = true;
    const before = state;
    const source = base === undefined ? undefined : versions[base];
    setState({ step: 'interpreting', text, parts, base });
    setInterpretError(null);
    setCreateError(null);
    sent.current.clear();
    try {
      const request = interpretRequest(text, parts);
      const interpretation = await interpretModelText(
        source
          ? { ...request, sourceFileId: null, sourceJobId: source.job.jobId }
          : { ...request, sourceFileId: sourceFileId ?? null },
      );
      if (preciseWithoutConfirm && interpretation.kind === 'PRECISE_EDIT') {
        // 해석한 계획 그대로 바로 접수한다. 접수가 안 되면 수치 고치기 카드(접수 실패 문구)로 남는다
        const next = { text, parts, interpretation, base };
        const body = createBody(interpretation, initialDraft(interpretation));
        const outcome = await submitJob(withSource(body, base), next, true);
        if (outcome === 'failed') setState({ step: 'confirm', ...next });
        return outcome === 'entered';
      }
      setState({
        step: CONFIRMABLE.has(interpretation.kind) ? 'confirm' : 'reply',
        text,
        parts,
        interpretation,
        base,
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
    const { text, parts, interpretation, base } = state;
    const job = tracked.job;
    // 실패 카드의 '다시 만들기' 접수 실패 문구가 확인 카드에 남지 않게 한다
    setCreateError(null);
    setState(
      text !== undefined && interpretation
        ? {
            step: 'confirm',
            text,
            parts,
            interpretation,
            draft: job ? draftFromJob(job, interpretation) : undefined,
            from: job ?? undefined,
            base,
          }
        : { step: 'idle' },
    );
  };

  /** 처음 글에 더 쓴 글을 덧붙여 다시 해석한다 (확인 · 되물음 단계에서만) */
  const appendText = (more: string): Promise<boolean> => {
    if (state.step !== 'reply' && state.step !== 'confirm') {
      return Promise.resolve(false);
    }
    const parts = [...sentTexts(state.text, state.parts), more.trim()];
    const text = joinTexts(parts);
    return run(text, state.base, parts);
  };

  /** 다 만든 모양(모델 칸에서 고른 것)을 말로 고친다: 수정 N이 된다 */
  const edit = (text: string): Promise<boolean> => {
    if (versions.length === 0) return Promise.resolve(false);
    return run(text, Math.min(selected, versions.length - 1));
  };

  return {
    state,
    /** 접수한 작업의 상태 · 그만 만들기 */
    tracked,
    /** 입력창 아래 문구: 글 해석 실패, 만드는 동안 보냄, 해석과 맞지 않아 처음으로 돌아옴. 다시 보내면 지운다 */
    interpretError,
    creating,
    /** 확인 카드 · 실패 카드의 접수 실패 문구 */
    createError,

    /** 새로 해석한다(새로 만들기 · 올린 파일 고치기). 다 만든 모양이 있을 때 입력창 글은 send(→ edit)로 보낸다 */
    interpret: (text: string) => run(text),

    /**
     * 처음 글에 더 쓴 글을 덧붙여 다시 해석한다: 되물음의 답, 확인 카드를 본 뒤 입력창에 쓴 "더 바꿀 점" (BE 화면 흐름 문서 ②).
     * 현재 문장만 500자로 검사한다. 앞 문장들은 별도 이력으로 보내 문맥을 보존한다.
     */
    appendText,

    edit,

    /**
     * 입력창에 쓴 글을 보낸다(02 입력창, S15P31D110-236): 확인 · 되물음 단계면 처음 글에 덧붙이고,
     * 다 만든 모양이 있으면 고른 모양을 고치고, 그 밖이면(하지 않는 요청 뒤 포함) 새로 해석한다
     */
    send(text: string): Promise<boolean> {
      if (appendsToText(state)) return appendText(text);
      return versions.length > 0 ? edit(text) : run(text);
    },

    /**
     * 확인 단계에 둘 카드가 수치 고치기 카드(PreciseValues)인지. 정밀 편집에서 그만두거나 실패해 돌아왔을 때,
     * 확인 카드 없이 접수하는 흐름(preciseWithoutConfirm)이면 늘. 아니면 확인 카드(GenConfirm)
     */
    preciseValues:
      state.step === 'confirm' &&
      state.interpretation.kind === 'PRECISE_EDIT' &&
      (state.from !== undefined || preciseWithoutConfirm),

    /** 확인 카드의 '이대로 만들기'. 고치는 원본(고른 모양 · 올린 파일)을 여기서 붙인다(새로 만들기는 보내지 않음) */
    confirm(body: ModelJobCreate) {
      if (state.step !== 'confirm') return Promise.resolve(false);
      const { text, parts, interpretation, base } = state;
      return submit(withSource(body, base), {
        text,
        parts,
        interpretation,
        base,
      });
    },

    /** 실패 카드의 '다시 만들기': 같은 계획으로 새 작업 */
    retry() {
      const job = tracked.job;
      if (state.step !== 'job' || !job) return Promise.resolve(false);
      const { text, parts, interpretation, base } = state;
      const baseJobId =
        base === undefined ? undefined : versions[base]?.job.jobId;
      return submit(
        {
          ...retryBody(job, baseJobId),
          ...(interpretation && {
            interpretationId: interpretation.interpretationId,
          }),
        },
        { text, parts, interpretation, base },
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

    /** 따라가는 작업 (이 탭에 적어 둘 때 쓴다, gen-session). 작업 단계가 아니면 없다 */
    jobEntry:
      state.step === 'job'
        ? ({
            jobId: state.jobId,
            text: state.text,
            parts: state.parts,
            interpretation: state.interpretation,
            base: state.base,
          } satisfies GenRecord['job'])
        : undefined,

    /**
     * 말로 만들기를 처음으로 되돌린다: 모양 목록 · 작업 · 문구를 모두 비운다.
     * '이 모양으로 진행'으로 견적에 넣었거나 고객이 모델 칩을 뺐을 때 (S15P31D110-236). 서버의 작업은 그대로 둔다
     */
    reset() {
      pendingKey.current = null;
      sent.current.clear();
      setState({ step: 'idle' });
      setCreated(null);
      setCreateError(null);
      setInterpretError(null);
      setVersions([]);
      setSelected(0);
    },

    /** 진행 중인 작업을 되찾아 이어서 보인다 (GET /model-jobs/active 등) */
    resume(job: ModelJob) {
      setCreated(job);
      setState({ step: 'job', jobId: job.jobId, ...baseContext(job) });
    },

    /** 다 만든 모양들 (처음 모양 · 수정 N) */
    versions,
    /** 모델 칸에서 고른 모양의 순서. 결과 카드 버튼 · 말로 고치기가 이 모양을 쓴다 */
    selected: Math.min(selected, Math.max(versions.length - 1, 0)),
    /** 처음 모양이나 가장 최근 수정만 고른다 (이력 고르기 두 칸과 같게, pickableVersions) */
    select(index: number) {
      if (pickableVersions(versions.length).includes(index)) setSelected(index);
    },
  };
}

export type TextToModel = ReturnType<typeof useTextToModel>;
