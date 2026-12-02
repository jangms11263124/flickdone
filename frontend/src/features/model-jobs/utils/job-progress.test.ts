import { describe, expect, it } from 'vitest';
import {
  elapsedSeconds,
  formatElapsed,
  isTakingLong,
  jobAnnouncement,
  jobChatTitle,
  jobPhase,
  jobSteps,
  queueWaitMinutes,
  stepProgress,
  typicalDuration,
} from './job-progress';
import { keyringHoleJob, modelJob } from './test-model-job';

const states = (job: Parameters<typeof jobSteps>[0]) =>
  jobSteps(job).map((step) => step.state);

describe('jobPhase', () => {
  it('GPU 대기는 차례 기다리기, 실행 · CPU 대기는 만드는 중, 끝난 상태는 그대로', () => {
    expect(jobPhase({ status: 'WAITING_GPU' })).toBe('queued');
    expect(jobPhase({ status: 'GPU_RUNNING' })).toBe('running');
    expect(jobPhase({ status: 'WAITING_CPU' })).toBe('running');
    expect(jobPhase({ status: 'CPU_RUNNING' })).toBe('running');
    expect(jobPhase({ status: 'SUCCEEDED' })).toBe('succeeded');
    expect(jobPhase({ status: 'FAILED' })).toBe('failed');
    expect(jobPhase({ status: 'CANCELED' })).toBe('canceled');
  });
});

describe('jobSteps', () => {
  it('새로 만들기는 6단계, 고리가 있으면 "크기 맞추고 고리 달기"', () => {
    expect(jobSteps(modelJob()).map((step) => step.label)).toEqual([
      '그림으로 먼저 그려 보기',
      '배경 지우기',
      '3D 모양 세우기',
      '출력할 수 있게 다듬기',
      '크기 맞추고 고리 달기',
      '출력할 수 있는지 확인',
    ]);
  });

  it('키링 구멍이 있으면 "크기 맞추고 키링 구멍 뚫기" (S15P31D110-371)', () => {
    expect(jobSteps(keyringHoleJob())[4]?.label).toBe(
      '크기 맞추고 키링 구멍 뚫기',
    );
    expect(
      jobSteps(
        keyringHoleJob({
          kind: 'PRECISE_EDIT',
          plan: { generative: null, operations: [{ op: 'KEYRING_HOLE' }] },
        }),
      ).map((step) => step.label),
    ).toContain('키링 구멍 뚫기');
  });

  it('기다리는 동안은 모두 남은 단계, 실행 단계(stage)에 맞춰 앞은 끝냄 · 지금은 하는 중', () => {
    expect(states(modelJob())).toEqual(new Array(6).fill('pending'));
    expect(
      states(modelJob({ status: 'GPU_RUNNING', stage: 'BUILDING_3D' })),
    ).toEqual(['done', 'done', 'current', 'pending', 'pending', 'pending']);
    expect(
      states(modelJob({ status: 'CPU_RUNNING', stage: 'APPLYING_OPERATIONS' })),
    ).toEqual(['done', 'done', 'done', 'done', 'current', 'pending']);
    expect(states(modelJob({ status: 'SUCCEEDED' }))).toEqual(
      new Array(6).fill('done'),
    );
  });

  it('단계 이름이 없거나 모르면 그 워커의 첫 단계, GPU의 UPLOADING_RESULT는 3D 모양 세우기', () => {
    expect(states(modelJob({ status: 'GPU_RUNNING' }))[0]).toBe('current');
    expect(
      states(modelJob({ status: 'GPU_RUNNING', stage: 'NEW_STAGE' }))[0],
    ).toBe('current');
    expect(
      states(modelJob({ status: 'GPU_RUNNING', stage: 'UPLOADING_RESULT' })),
    ).toEqual(['done', 'done', 'current', 'pending', 'pending', 'pending']);
    expect(states(modelJob({ status: 'WAITING_CPU' }))[3]).toBe('current');
    expect(
      states(modelJob({ status: 'CPU_RUNNING', stage: 'GENERATING_IMAGE' }))[3],
    ).toBe('current');
  });

  it('정밀 편집은 뒤 3단계만, 연산 이름은 계획에 든 것만', () => {
    const hole = modelJob({
      kind: 'PRECISE_EDIT',
      status: 'CPU_RUNNING',
      stage: 'CHECKING_DFM',
      plan: {
        generative: null,
        operations: [{ op: 'HOLE', face: 'TOP', diameterMm: 5, through: true }],
      },
    });
    expect(jobSteps(hole)).toEqual([
      { key: 'PRINTABLE', label: '출력할 수 있게 다듬기', state: 'done' },
      { key: 'OPERATIONS', label: '구멍 뚫기', state: 'done' },
      { key: 'CHECK', label: '출력할 수 있는지 확인', state: 'current' },
    ]);
    const plain = modelJob({ plan: { generative: null, operations: [] } });
    expect(jobSteps(plain)[4]?.label).toBe('크기 맞추기');
  });

  it('형태 편집은 "고쳐 보기" · "고치기"로 쓴다', () => {
    const labels = jobSteps(modelJob({ kind: 'SHAPE_EDIT' })).map(
      (step) => step.label,
    );
    expect(labels.slice(0, 3)).toEqual([
      '그림으로 먼저 고쳐 보기',
      '배경 지우기',
      '3D 모양 고치기',
    ]);
  });
});

describe('진행 막대 · 시간', () => {
  it('끝낸 단계 + 하는 중인 단계의 절반', () => {
    const steps = jobSteps(
      modelJob({ status: 'GPU_RUNNING', stage: 'BUILDING_3D' }),
    );
    expect(stepProgress(steps)).toBeCloseTo(2.5 / 6);
    expect(stepProgress([])).toBe(0);
  });

  it('보통 시간을 넘기면 오래 걸리는 중: 생성 3분, 정밀 편집 30초', () => {
    expect(isTakingLong('GENERATE', 180)).toBe(false);
    expect(isTakingLong('GENERATE', 181)).toBe(true);
    expect(isTakingLong('SHAPE_EDIT', 200)).toBe(true);
    expect(isTakingLong('PRECISE_EDIT', 31)).toBe(true);
    expect(isTakingLong('PRECISE_EDIT', 30)).toBe(false);
  });

  it('보통 걸리는 시간: 정밀 편집 10초, 나머지 2~3분', () => {
    expect(typicalDuration('GENERATE')).toBe('2~3분');
    expect(typicalDuration('SHAPE_EDIT')).toBe('2~3분');
    expect(typicalDuration('PRECISE_EDIT')).toBe('10초');
  });

  it('시작 시각(startedAt)이 있으면 거기서, 없으면 접수 시각부터 잰다', () => {
    const now = Date.parse('2026-11-03T05:16:12.000Z');
    expect(elapsedSeconds(modelJob(), now)).toBe(132);
    expect(
      elapsedSeconds(modelJob({ startedAt: '2026-11-03T05:15:00.000Z' }), now),
    ).toBe(72);
    expect(elapsedSeconds(modelJob(), Date.parse('2026-11-03T05:13:00Z'))).toBe(
      0,
    );
  });

  it('1분 12초 · 45초', () => {
    expect(formatElapsed(72)).toBe('1분 12초');
    expect(formatElapsed(45)).toBe('45초');
    expect(formatElapsed(65)).toBe('1분 5초');
  });

  it('앞 건수 × 2~3분, 앞에 없으면 null', () => {
    expect(queueWaitMinutes(2)).toEqual([4, 6]);
    expect(queueWaitMinutes(0)).toBeNull();
  });
});

describe('jobChatTitle', () => {
  it('대기 · 만드는 중 · 실패 · 그만둠의 대화 카드 제목, 다 만든 결과는 결과 화면이 정한다', () => {
    expect(jobChatTitle({ status: 'WAITING_GPU' })).toBe('순서에 올렸어요');
    expect(jobChatTitle({ status: 'CPU_RUNNING' })).toBe('만들기 시작했어요');
    expect(jobChatTitle({ status: 'FAILED' })).toBe('만들지 못했어요');
    expect(jobChatTitle({ status: 'CANCELED' })).toBe('그만 만들었어요');
    expect(jobChatTitle({ status: 'SUCCEEDED' })).toBeNull();
  });
});

describe('jobAnnouncement', () => {
  it('상태마다 한 줄, 앞 건수가 있으면 붙인다', () => {
    expect(jobAnnouncement(modelJob())).toBe('만들 차례를 기다리고 있어요.');
    expect(jobAnnouncement(modelJob({ queueAhead: 2 }))).toBe(
      '만들 차례를 기다리고 있어요. 앞에 2건이 있어요.',
    );
    expect(
      jobAnnouncement(modelJob({ status: 'GPU_RUNNING', stage: 'BAKING' })),
    ).toBe('모양을 만들고 있어요.');
    expect(jobAnnouncement(modelJob({ status: 'SUCCEEDED' }))).toBe(
      '다 만들었어요.',
    );
    expect(jobAnnouncement(modelJob({ status: 'FAILED' }))).toBe(
      '만들지 못했어요.',
    );
    expect(jobAnnouncement(modelJob({ status: 'CANCELED' }))).toBe(
      '그만 만들었어요.',
    );
  });
});
