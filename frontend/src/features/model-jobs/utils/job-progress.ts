import { MODEL_JOB_STAGES, type ModelJobStage } from '../api/contract';
import type { ModelJob } from '../api/model-jobs-api';

/** 화면 상태: 차례 기다리기(GenQueue) · 만드는 중(GenProgress) · 결과 · 실패 · 그만둠 */
export type JobPhase =
  'queued' | 'running' | 'succeeded' | 'failed' | 'canceled';

export function jobPhase(job: Pick<ModelJob, 'status'>): JobPhase {
  switch (job.status) {
    case 'WAITING_GPU':
      return 'queued';
    case 'GPU_RUNNING':
    case 'WAITING_CPU':
    case 'CPU_RUNNING':
      return 'running';
    case 'SUCCEEDED':
      return 'succeeded';
    case 'FAILED':
      return 'failed';
    case 'CANCELED':
      return 'canceled';
  }
}

/** 와이어프레임의 6단계. 앞 셋은 GPU, 뒤 셋은 CPU 단계다 (계약 5.2 처리 순서) */
type StepKey =
  'DRAW' | 'CUTOUT' | 'BUILD' | 'PRINTABLE' | 'OPERATIONS' | 'CHECK';
const GPU_STEPS: readonly StepKey[] = ['DRAW', 'CUTOUT', 'BUILD'];
const CPU_STEPS: readonly StepKey[] = ['PRINTABLE', 'OPERATIONS', 'CHECK'];

export type StepState = 'done' | 'current' | 'pending';
export type JobStep = { key: StepKey; label: string; state: StepState };

/** 진행 단계(계약 4.2) → 화면 단계. UPLOADING_RESULT는 GPU(굽기 뒤 올리기)와 CPU(결과 올리기) 둘 다 보낸다 */
const STAGE_STEP: Record<ModelJobStage, StepKey> = {
  DOWNLOADING_SOURCE: 'DRAW',
  RENDERING_SOURCE: 'DRAW',
  GENERATING_IMAGE: 'DRAW',
  EDITING_IMAGE: 'DRAW',
  REMOVING_BACKGROUND: 'CUTOUT',
  BUILDING_3D: 'BUILD',
  EDITING_3D: 'BUILD',
  BAKING: 'BUILD',
  MAKING_PRINTABLE: 'PRINTABLE',
  APPLYING_OPERATIONS: 'OPERATIONS',
  CHECKING_DFM: 'CHECK',
  UPLOADING_RESULT: 'CHECK',
};

function isStage(stage: string | null): stage is ModelJobStage {
  return (MODEL_JOB_STAGES as readonly string[]).includes(stage ?? '');
}

/** 지금 하는 단계. 다른 쪽 워커의 단계 이름이 오면 그 워커의 단계 안으로 맞춘다 (GPU의 UPLOADING_RESULT → 3D 모양 세우기) */
function currentStep(
  job: Pick<ModelJob, 'status' | 'stage'>,
): StepKey | 'NONE' | 'ALL' {
  const mapped = isStage(job.stage) ? STAGE_STEP[job.stage] : null;
  switch (job.status) {
    case 'GPU_RUNNING':
      if (!mapped) return 'DRAW';
      return GPU_STEPS.includes(mapped) ? mapped : 'BUILD';
    case 'WAITING_CPU':
      return 'PRINTABLE';
    case 'CPU_RUNNING':
      return mapped && CPU_STEPS.includes(mapped) ? mapped : 'PRINTABLE';
    case 'SUCCEEDED':
      return 'ALL';
    default:
      return 'NONE';
  }
}

type StepSource = Pick<ModelJob, 'kind' | 'status' | 'stage' | 'plan'>;

/** 정밀 편집은 GPU 단계 없이 뒤 셋만 보인다 */
export function jobSteps(job: StepSource): JobStep[] {
  const keys =
    job.kind === 'PRECISE_EDIT' ? CPU_STEPS : [...GPU_STEPS, ...CPU_STEPS];
  const current = currentStep(job);
  let index: number;
  if (current === 'ALL') index = keys.length;
  else if (current === 'NONE') index = -1;
  else index = keys.indexOf(current);
  return keys.map((key, i) => {
    let state: StepState = 'pending';
    if (i < index) state = 'done';
    else if (i === index) state = 'current';
    return { key, label: stepLabel(key, job), state };
  });
}

function stepLabel(key: StepKey, job: StepSource): string {
  const shapeEdit = job.kind === 'SHAPE_EDIT';
  switch (key) {
    case 'DRAW':
      return shapeEdit ? '그림으로 먼저 고쳐 보기' : '그림으로 먼저 그려 보기';
    case 'CUTOUT':
      return '배경 지우기';
    case 'BUILD':
      return shapeEdit ? '3D 모양 고치기' : '3D 모양 세우기';
    case 'PRINTABLE':
      return '출력할 수 있게 다듬기';
    case 'OPERATIONS':
      return operationsLabel(job);
    case 'CHECK':
      return '출력할 수 있는지 확인';
  }
}

/** "크기 맞추고 키링 구멍 뚫기"처럼 계획에 든 연산만 쓴다. 새로 만들면 늘 가장 긴 변을 맞춘다 */
function operationsLabel(job: StepSource): string {
  const ops = job.plan.operations ?? [];
  const resize =
    job.kind === 'GENERATE' || ops.some((op) => op.op === 'RESIZE');
  const rest = [
    ops.some((op) => op.op === 'HOLE') && '구멍 뚫기',
    ops.some((op) => op.op === 'KEYRING_LOOP') && '고리 달기',
    ops.some((op) => op.op === 'KEYRING_HOLE') && '키링 구멍 뚫기',
  ].filter((label): label is string => !!label);
  if (rest.length === 0) return '크기 맞추기';
  return resize ? `크기 맞추고 ${rest.join(' · ')}` : rest.join(' · ');
}

/** 진행 막대 비율(0~1): 끝낸 단계 + 하는 중인 단계의 절반 */
export function stepProgress(steps: readonly JobStep[]): number {
  if (steps.length === 0) return 0;
  const done = steps.filter((step) => step.state === 'done').length;
  const current = steps.some((step) => step.state === 'current') ? 0.5 : 0;
  return (done + current) / steps.length;
}

/** 보통 걸리는 시간 (계약 9장: 생성 · 형태 편집 약 1.5~3분, 정밀 편집 10초 이내) */
export function typicalDuration(kind: ModelJob['kind']): string {
  return kind === 'PRECISE_EDIT' ? '10초' : '2~3분';
}

/** 보통 걸리는 시간을 넘긴 초: 생성 · 형태 편집 3분, 정밀 편집 30초 */
const LONG_AFTER_SECONDS: Record<ModelJob['kind'], number> = {
  GENERATE: 180,
  SHAPE_EDIT: 180,
  PRECISE_EDIT: 30,
};

/** 보통보다 오래 걸리는 중인지. 화면은 "보통 2~3분" 대신 "조금 더 걸리고 있어요"를 보인다 */
export function isTakingLong(kind: ModelJob['kind'], elapsed: number): boolean {
  return elapsed > LONG_AFTER_SECONDS[kind];
}

/** 시작한 뒤 지난 초. 시작 시각(BE 제안 startedAt)이 없으면 접수 시각부터 잰다 */
export function elapsedSeconds(
  job: Pick<ModelJob, 'createdAt' | 'startedAt'>,
  now: number,
): number {
  const start = Date.parse(job.startedAt ?? job.createdAt);
  if (Number.isNaN(start)) return 0;
  return Math.max(0, Math.floor((now - start) / 1000));
}

/** 1분 12초 · 45초 */
export function formatElapsed(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes === 0) return `${rest}초`;
  return `${minutes}분 ${rest}초`;
}

/** 내 차례까지 예상 분: 앞 건수 × 건당 2~3분. 앞에 없으면 null */
export function queueWaitMinutes(ahead: number): [number, number] | null {
  if (ahead <= 0) return null;
  return [ahead * 2, ahead * 3];
}

/**
 * AI 대화에 남길 카드 제목 (와이어프레임 GenQueue "순서에 올렸어요" · GenProgress "만들기 시작했어요").
 * 다 만든 결과의 제목("처음 모양을 만들었어요" · "수정 1을 만들었어요")은 결과 카드(versionTitle)가 정한다
 */
export function jobChatTitle(job: Pick<ModelJob, 'status'>): string | null {
  switch (jobPhase(job)) {
    case 'queued':
      return '순서에 올렸어요';
    case 'running':
      return '만들기 시작했어요';
    case 'failed':
      return '만들지 못했어요';
    case 'canceled':
      return '그만 만들었어요';
    case 'succeeded':
      return null;
  }
}

/** 화면 읽기 프로그램에 알릴 한 줄. 시간처럼 자주 바뀌는 값은 넣지 않는다 */
export function jobAnnouncement(job: ModelJob): string {
  switch (jobPhase(job)) {
    case 'queued':
      return typeof job.queueAhead === 'number' && job.queueAhead > 0
        ? `만들 차례를 기다리고 있어요. 앞에 ${job.queueAhead}건이 있어요.`
        : '만들 차례를 기다리고 있어요.';
    case 'running': {
      const step = jobSteps(job).find((s) => s.state === 'current');
      return step ? `${step.label} 중이에요.` : '모양을 만들고 있어요.';
    }
    case 'succeeded':
      return '다 만들었어요.';
    case 'failed':
      return '만들지 못했어요.';
    case 'canceled':
      return '그만 만들었어요.';
  }
}
