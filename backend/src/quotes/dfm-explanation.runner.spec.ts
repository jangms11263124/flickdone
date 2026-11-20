import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { ExplanationRequest } from '../ai/dfm-explanation.types';
import { QwenDfmExplanationProvider } from '../ai/qwen-dfm-explanation.provider';
import type { Env } from '../config/env';
import type { Db } from '../db/drizzle.module';
import type { DfmCheck } from '../dfm/dfm-rules';
import {
  createDfmExplanationModel,
  DfmExplanationRunner,
  MAX_PENDING_EXPLANATIONS,
  type DfmExplanationJob,
} from './dfm-explanation.runner';

const config = (values: Partial<Env>) =>
  ({
    get: (key: keyof Env) => values[key],
  }) as unknown as ConfigService<Env, true>;

describe('DFM 설명 설정 (DFM_EXPLAIN_ENABLE_MODEL)', () => {
  it('0이면 모델을 만들지 않고, 실행기는 아무것도 하지 않는다', async () => {
    expect(
      createDfmExplanationModel(config({ DFM_EXPLAIN_ENABLE_MODEL: '0' })),
    ).toBeNull();
    const runner = new DfmExplanationRunner({} as Db, null);
    runner.start({
      quoteId: 'q',
      quoteNo: 'Q-1',
      quoteRevisionId: 'r',
      policyVersion: 'v',
      items: [
        {
          quoteRevisionItemId: 'i',
          meshAnalysisId: 'm',
          materialCode: 'STD_GREY',
          checks: [],
        },
      ],
    });
    await expect(runner.settled()).resolves.toBeUndefined();
  });

  it('1이면 공용 대기열을 쓰는 Qwen 제공자를 만든다 (주소·키는 QWEN_*)', () => {
    expect(
      createDfmExplanationModel(
        config({
          DFM_EXPLAIN_ENABLE_MODEL: '1',
          QWEN_MODEL: 'qwen-test',
          AI_MODEL_CALL_LIMIT_MODE: 'cumulative',
          AI_MVP_MAX_MODEL_CALLS: 80,
        }),
      ),
    ).toBeInstanceOf(QwenDfmExplanationProvider);
  });
});

describe('DFM 설명 차례 처리 (공용 AI 대기열 보호)', () => {
  const warn: DfmCheck = {
    ruleCode: 'MIN_WALL',
    verdict: 'WARN',
    measured: 0.5,
    threshold: 0.6,
    rawMeasured: '0.5',
    unit: 'MM',
    explanation: '기본 문구',
  };
  const job = (count: number): DfmExplanationJob => ({
    quoteId: randomUUID(),
    quoteNo: 'Q-1',
    quoteRevisionId: randomUUID(),
    policyVersion: 'v1',
    items: Array.from({ length: count }, () => ({
      quoteRevisionItemId: randomUUID(),
      meshAnalysisId: randomUUID(),
      materialCode: 'STD_GREY',
      checks: [warn],
    })),
  });
  // 저장은 시험하지 않는다 (e2e에서 확인)
  const db = { transaction: () => Promise.resolve() } as unknown as Db;
  /** release 전까지 답하지 않는 모델. 동시에 몇 개 불렸는지 센다 */
  function gatedModel() {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const state = { active: 0, maxActive: 0, calls: 0 };
    const model = {
      complete: async (request: ExplanationRequest) => {
        state.calls++;
        state.active++;
        state.maxActive = Math.max(state.maxActive, state.active);
        await gate;
        state.active--;
        return { rawOutput: request.requestId, model: 'm', latencyMs: 1 };
      },
    };
    return { model, state, release: () => open() };
  }
  const nextTick = () => new Promise((resolve) => setImmediate(resolve));
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('WARN 품목이 여러 개여도 한 번에 1개씩 차례로 부른다 (여러 견적도 같은 줄)', async () => {
    const { model, state, release } = gatedModel();
    const runner = new DfmExplanationRunner(db, model);
    runner.start(job(3));
    runner.start(job(2));
    await nextTick();
    expect(state).toMatchObject({ calls: 1, active: 1 });
    release();
    await runner.settled();
    expect(state).toMatchObject({ calls: 5, maxActive: 1 });
  });

  it('모두 PASS인 품목은 차례에 넣지 않는다', async () => {
    const { model, state, release } = gatedModel();
    release();
    const runner = new DfmExplanationRunner(db, model);
    const passed = job(2);
    passed.items[0]!.checks = [{ ...warn, verdict: 'PASS', measured: 1 }];
    runner.start(passed);
    await runner.settled();
    expect(state.calls).toBe(1);
  });

  it('핀 분리로 나눈 미세 피처 WARN은 설명하지 않는다 (DFM-11)', async () => {
    const pin: DfmCheck = {
      ruleCode: 'MIN_FEATURE',
      verdict: 'WARN',
      measured: null,
      threshold: 0.3,
      rawMeasured: null,
      unit: 'MM',
      explanation: '가는 핀이 있어요. 굵기를 다 재지 못해 확인이 필요해요.',
      pinSplit: 'PIN_UNSIZED',
    };
    const requests: string[] = [];
    const model = {
      complete: (request: ExplanationRequest) => {
        requests.push(JSON.stringify(request));
        return Promise.resolve({
          rawOutput: request.requestId,
          model: 'm',
          latencyMs: 1,
        });
      },
    };
    const runner = new DfmExplanationRunner(db, model);
    const onlyPin = job(1);
    onlyPin.items[0]!.checks = [pin];
    runner.start(onlyPin);
    await runner.settled();
    expect(requests).toEqual([]);
    const mixed = job(1);
    mixed.items[0]!.checks = [warn, pin];
    runner.start(mixed);
    await runner.settled();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain('MIN_WALL');
    expect(requests[0]).not.toContain('MIN_FEATURE');
  });

  it('벽 두께 제외 관측 안내는 설명하지 않는다 (수치는 PASS라 AI 입력 계약과 모순)', async () => {
    const notice: DfmCheck = {
      ruleCode: 'MIN_WALL',
      verdict: 'WARN',
      measured: 1,
      threshold: 0.6,
      rawMeasured: '1',
      unit: 'MM',
      explanation: '벽 두께는 선택한 재질 기준을 충족해요.',
      wallNotice: 'EXCLUDED_SHORT',
    };
    const overhang: DfmCheck = {
      ruleCode: 'OVERHANG',
      verdict: 'WARN',
      measured: 0.41,
      threshold: 0.3,
      rawMeasured: '0.41',
      unit: 'RATIO',
      explanation: '기본 문구',
    };
    const requests: string[] = [];
    const model = {
      complete: (request: ExplanationRequest) => {
        requests.push(JSON.stringify(request));
        return Promise.resolve({
          rawOutput: request.requestId,
          model: 'm',
          latencyMs: 1,
        });
      },
    };
    const runner = new DfmExplanationRunner(db, model);
    const onlyNotice = job(1);
    onlyNotice.items[0]!.checks = [notice];
    runner.start(onlyNotice);
    await runner.settled();
    expect(requests).toEqual([]);
    const mixed = job(1);
    mixed.items[0]!.checks = [notice, overhang];
    runner.start(mixed);
    await runner.settled();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain('OVERHANG');
    expect(requests[0]).not.toContain('MIN_WALL');
  });

  it('밀린 설명이 상한이면 새 품목은 부르지 않고 기본 문구로 둔다', async () => {
    const { model, state, release } = gatedModel();
    const runner = new DfmExplanationRunner(db, model);
    runner.start(job(MAX_PENDING_EXPLANATIONS + 3));
    release();
    await runner.settled();
    expect(state.calls).toBe(MAX_PENDING_EXPLANATIONS);
    // 줄이 비면 다시 받는다
    runner.start(job(1));
    await runner.settled();
    expect(state.calls).toBe(MAX_PENDING_EXPLANATIONS + 1);
  });

  it('종료가 시작되면 기다리지 않고, 차례가 안 온 설명과 새 설명은 건너뛴다', async () => {
    const { model, state, release } = gatedModel();
    const runner = new DfmExplanationRunner(db, model);
    runner.start(job(3));
    await nextTick();
    expect(runner.beforeApplicationShutdown()).toBeUndefined();
    runner.start(job(1));
    release();
    await runner.settled();
    expect(state.calls).toBe(1);
  });
});
