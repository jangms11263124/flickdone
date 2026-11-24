import { and, eq } from 'drizzle-orm';
import request from 'supertest';
import { allowedAdvice, reasonCode } from '../src/ai/dfm-explanation.catalog';
import type { ExplanationRequest } from '../src/ai/dfm-explanation.types';
import { PgListener } from '../src/db/pg-listener';
import * as s from '../src/db/schema';
import { writePolicySnapshot } from '../src/db/seed/import-policy';
import {
  DFM_EXPLANATION_MODEL,
  DfmExplanationRunner,
} from '../src/quotes/dfm-explanation.runner';
import { ShapeEmbeddingProvider } from '../src/quotes/quote-rag.service';
import { reviewTaskDetailResponseSchema } from '../src/review/review-task.schema';
import {
  createOrderAuthHarness,
  registerAndLogin,
  type OrderAuthHarness,
} from './support/order-auth.fixture';
import { samplePricingPolicy } from './support/pricing-policy.sample';
import {
  measured,
  quoteFixture,
  quoteRequest,
  quoteResult,
} from './support/quote-calculation.fixture';

/** S15P31D110-201: 견적 커밋 뒤 DFM AI 설명 저장 (docs/api.md 12.2, ERD 4.12) */
const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

/** 모델이 고를 수 있는 첫 사유·권고로 답한다 (판정·수치는 그대로) */
const answer = (req: ExplanationRequest) => ({
  rawOutput: JSON.stringify({
    requestId: req.requestId,
    snapshotHash: req.snapshotHash,
    checks: req.checks.map((fact) => ({
      ruleCode: fact.ruleCode,
      verdict: fact.verdict,
      measured: fact.measured,
      threshold: fact.threshold,
      unit: fact.unit,
      reasonCode: reasonCode(fact),
      adviceCodes: [allowedAdvice(fact)[0]],
    })),
  }),
  model: 'qwen-test',
  latencyMs: 1,
});

describeIfDb('DFM AI 설명 연결 (e2e)', () => {
  let context: OrderAuthHarness;
  let runner: DfmExplanationRunner;
  /** 견적 화면 신호(QUOTE_UPDATED)를 받은 견적 번호 */
  const signals: string[] = [];
  /** NOTIFY는 커밋 뒤 따로 도착한다 → 잠깐 기다려 본다 */
  const signalled = async (quoteNo: string, waitMs = 2000) => {
    for (let waited = 0; waited < waitMs; waited += 50) {
      if (signals.includes(quoteNo)) return true;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return signals.includes(quoteNo);
  };
  const model = {
    complete: jest.fn((req: ExplanationRequest) =>
      Promise.resolve(answer(req)),
    ),
  };
  const embedding = {
    embeddingVersion: 'quote-test-v1',
    embedShape: jest.fn(() =>
      Promise.resolve({ vector: [1, 0], embeddingVersion: 'quote-test-v1' }),
    ),
  };

  const dfmRows = (quoteId: string) =>
    context.db
      .select({
        row: s.dfmResults,
        revisionId: s.quoteRevisionItems.quoteRevisionId,
      })
      .from(s.dfmResults)
      .innerJoin(
        s.quoteRevisionItems,
        eq(s.quoteRevisionItems.id, s.dfmResults.quoteRevisionItemId),
      )
      .where(eq(s.quoteRevisionItems.quoteId, quoteId));
  const wallRow = async (quoteId: string) =>
    (await dfmRows(quoteId)).find((r) => r.row.ruleCode === 'MIN_WALL')!.row;
  const logs = (quoteId: string) =>
    context.db
      .select()
      .from(s.aiCallLogs)
      .where(
        and(
          eq(s.aiCallLogs.quoteId, quoteId),
          eq(s.aiCallLogs.kind, 'DFM_EXPLAIN'),
        ),
      );
  /** 벽 0.4mm = STD_GREY WARN(기준 0.6), 나머지 PASS */
  async function warnQuote(patch: Record<string, unknown> = {}) {
    const f = await quoteFixture(context, 1, patch);
    await measured(context, f.files[0]!, { wallThicknessP01Mm: '0.4' }); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    return f;
  }

  beforeAll(async () => {
    context = await createOrderAuthHarness((builder) =>
      builder
        .overrideProvider(ShapeEmbeddingProvider)
        .useValue(embedding)
        .overrideProvider(DFM_EXPLANATION_MODEL)
        .useValue(model),
    );
    await context.db.transaction((tx) =>
      writePolicySnapshot(tx, samplePricingPolicy, {}),
    );
    runner = context.app.get(DfmExplanationRunner);
    context.app
      .get(PgListener)
      .channel('quote_events')
      .subscribe((quoteNo) => signals.push(quoteNo));
  }, 30000);
  afterAll(async () => {
    await context?.close();
  });
  beforeEach(async () => {
    await context.db.delete(s.rateLimitCounters);
    model.complete
      .mockReset()
      .mockImplementation((req) => Promise.resolve(answer(req)));
  });

  it('WARN 품목: 응답은 기본 문구로 먼저 끝나고, 커밋 뒤 AI 설명을 저장·기록하며 조회에 보인다', async () => {
    const f = await warnQuote();
    const result = quoteResult(
      (await quoteRequest(context, f, 'finalize').expect(201)).body,
    );
    expect(result.status).toBe('QUOTED');
    const before = await wallRow(f.quote.id);
    const responded = result.items[0]!.dfm.checks.find(
      (c) => c.ruleCode === 'MIN_WALL',
    )!;
    expect(responded).toMatchObject({
      verdict: 'WARN',
      explanationSource: 'DEFAULT',
    });

    await runner.settled();
    expect(model.complete).toHaveBeenCalledTimes(1);
    // 모델에는 PASS가 아닌 판정만 간다
    expect(
      model.complete.mock.calls[0]![0].checks.map((c) => c.ruleCode),
    ).toEqual(['MIN_WALL']);
    const after = await dfmRows(f.quote.id);
    const wall = after.find((r) => r.row.ruleCode === 'MIN_WALL')!.row;
    expect(wall).toMatchObject({
      verdict: 'WARN',
      explanationSource: 'AI',
      explanationModel: 'qwen-test',
      explanationPromptVersion: 'dfm-explanation-r2',
    });
    expect(wall.explanation).not.toBe(before.explanation);
    expect(wall.measuredValue).toBe(before.measuredValue);
    for (const { row } of after.filter((r) => r.row.ruleCode !== 'MIN_WALL'))
      expect(row.explanationSource).toBe('DEFAULT');

    const [log, ...rest] = await logs(f.quote.id);
    expect(rest).toHaveLength(0);
    expect(log).toMatchObject({
      attemptNo: 1,
      schemaValid: true,
      model: 'qwen-test',
      promptVersion: 'dfm-explanation-r2',
      error: null,
      result: { outcome: 'AI', applied: 1 },
    });

    const shown = await request(context.app.getHttpServer())
      .get(`/api/v1/quotes/${f.quoteNo}`)
      .set('Authorization', f.customer.authorization)
      .expect(200);
    // 보고 있는 화면이 다시 읽게 신호를 보낸다 (05·주문 확정 화면은 같은 견적 응답을 쓴다)
    expect(await signalled(f.quoteNo)).toBe(true);
    const checks = quoteResult(shown.body).items[0]!.dfm.checks;
    expect(checks.find((c) => c.ruleCode === 'MIN_WALL')).toMatchObject({
      explanation: wall.explanation,
      explanationSource: 'AI',
    });
    for (const check of checks.filter((c) => c.ruleCode !== 'MIN_WALL'))
      expect(check.explanationSource).toBe('DEFAULT');
  });

  it('모두 PASS면 모델을 부르지 않고 기록도 남기지 않는다', async () => {
    const f = await quoteFixture(context);
    await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    await quoteRequest(context, f, 'finalize').expect(201);
    await runner.settled();
    expect(model.complete).not.toHaveBeenCalled();
    expect(await logs(f.quote.id)).toHaveLength(0);
  });

  it.each([
    [
      '서버 오류',
      () => Promise.reject(new Error('upstream')),
      'MODEL_ERROR',
      null,
    ],
    [
      '형식이 틀린 답',
      () =>
        Promise.resolve({
          rawOutput: 'not JSON',
          model: 'qwen-test',
          latencyMs: 1,
        }),
      'MODEL_INVALID_OUTPUT',
      false,
    ],
  ] as const)(
    '%s → 기본 문구 유지, 견적은 그대로, 실패 기록',
    async (_name, reply, failure, schemaValid) => {
      model.complete.mockImplementation(reply);
      const f = await warnQuote();
      await quoteRequest(context, f, 'finalize').expect(201);
      const before = await wallRow(f.quote.id);
      await runner.settled();
      expect(model.complete).toHaveBeenCalledTimes(1);
      expect(await wallRow(f.quote.id)).toEqual(before);
      const [quote] = await context.db
        .select()
        .from(s.quotes)
        .where(eq(s.quotes.id, f.quote.id));
      expect(quote?.status).toBe('QUOTED');
      // 기본 문구 그대로면 화면 신호를 보내지 않는다
      expect(await signalled(f.quoteNo, 500)).toBe(false);
      const saved = await logs(f.quote.id);
      expect(saved).toHaveLength(1);
      expect(saved[0]).toMatchObject({
        error: failure,
        schemaValid,
        result: { outcome: 'FALLBACK', applied: 0 },
      });
    },
  );

  it('답을 기다리는 사이 행이 바뀌었으면 덮어쓰지 않는다', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let called!: () => void;
    const calledOnce = new Promise<void>((resolve) => (called = resolve));
    model.complete.mockImplementation(async (req) => {
      called();
      await gate;
      return answer(req);
    });
    const f = await warnQuote();
    await quoteRequest(context, f, 'finalize').expect(201);
    await calledOnce;
    const wall = await wallRow(f.quote.id);
    await context.db
      .update(s.dfmResults)
      .set({ explanation: '이미 바뀐 설명' })
      .where(eq(s.dfmResults.id, wall.id));
    release();
    await runner.settled();
    expect(await wallRow(f.quote.id)).toMatchObject({
      explanation: '이미 바뀐 설명',
      explanationSource: 'DEFAULT',
    });
    const saved = await logs(f.quote.id);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ result: { outcome: 'AI', applied: 0 } });
  });

  it('저장하지 않은 요청(검토 확인 409)은 설명을 시작하지 않는다', async () => {
    const f = await quoteFixture(context);
    await measured(context, f.files[0]!, { wallThicknessP01Mm: '0.3999' }); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    await quoteRequest(context, f, 'finalize', {}).expect(409);
    await runner.settled();
    expect(model.complete).not.toHaveBeenCalled();
  });

  it('같은 멱등 키로 다시 보내면 저장된 응답만 주고 다시 부르지 않는다', async () => {
    const f = await warnQuote();
    const key = `dfm-${f.quote.id}`;
    await quoteRequest(context, f, 'finalize', undefined, key).expect(201);
    await quoteRequest(context, f, 'finalize', undefined, key).expect(201);
    await runner.settled();
    expect(model.complete).toHaveBeenCalledTimes(1);
    expect(await logs(f.quote.id)).toHaveLength(1);
  });

  it('검토 큐 상세도 출처를 주고, 운영자 조정 리비전도 커밋 뒤 설명을 만든다', async () => {
    const operator = await registerAndLogin(context, 'OPERATOR');
    const f = await warnQuote({ quantity: 100 }); // 수량 100 → 검토
    const result = quoteResult(
      (await quoteRequest(context, f, 'finalize').expect(201)).body,
    );
    expect(result.status).toBe('IN_REVIEW');
    await runner.settled();
    model.complete.mockClear();
    const [task] = await context.db
      .select()
      .from(s.reviewTasks)
      .where(eq(s.reviewTasks.quoteId, f.quote.id));
    const detail = reviewTaskDetailResponseSchema.parse(
      (
        await request(context.app.getHttpServer())
          .get(`/api/v1/admin/review-tasks/${task!.publicId}`)
          .set('Authorization', operator.authorization)
          .expect(200)
      ).body,
    );
    expect(
      detail.items[0]!.dfm.checks.find((c) => c.ruleCode === 'MIN_WALL'),
    ).toMatchObject({ explanationSource: 'AI' });
    await request(context.app.getHttpServer())
      .post(`/api/v1/admin/review-tasks/${task!.publicId}/adjust`)
      .set('Authorization', operator.authorization)
      .send({ items: [], reason: '수량 확인 뒤 엔진 단가로 확정' })
      .expect(200);
    await runner.settled();
    expect(model.complete).toHaveBeenCalledTimes(1);
    const rows = await dfmRows(f.quote.id);
    const [revision] = await context.db
      .select()
      .from(s.quoteRevisions)
      .where(
        and(
          eq(s.quoteRevisions.quoteId, f.quote.id),
          eq(s.quoteRevisions.revisionNo, 2),
        ),
      );
    expect(
      rows.find(
        (r) => r.revisionId === revision!.id && r.row.ruleCode === 'MIN_WALL',
      )?.row.explanationSource,
    ).toBe('AI');
  });
});
