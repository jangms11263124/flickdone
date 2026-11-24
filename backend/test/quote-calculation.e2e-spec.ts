import { Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { and, count, eq } from 'drizzle-orm';
import request from 'supertest';
import * as s from '../src/db/schema';
import { writePolicySnapshot } from '../src/db/seed/import-policy';
import { sha256Hex } from '../src/auth/auth-crypto';
import { PG_POOL } from '../src/db/drizzle.module';
import { Client, type Pool } from 'pg';
import { ShapeEmbeddingProvider } from '../src/quotes/quote-rag.service';
import {
  createOrderAuthHarness,
  registerAndLogin,
} from './support/order-auth.fixture';
import { samplePricingPolicy } from './support/pricing-policy.sample';
import {
  quoteFixture,
  measured,
  quoteRequest,
  quoteResult,
  estimateResult,
  geometryMeasurement,
} from './support/quote-calculation.fixture';
import {
  featureStatus,
  wallStatus,
} from './support/dfm-measurement-status.fixture';
import { accountChangePatch } from './support/order-account-change';
import { unresolvedMaterialCases } from './support/quote-review-cases';
import { reviewResolutionResponseSchema } from '../src/review/review-task.schema';
import { byCodeUnit } from './support/compare';

let context: Awaited<ReturnType<typeof createOrderAuthHarness>>;
const provider = {
  embeddingVersion: 'quote-test-v1',
  embedShape: jest.fn(() =>
    Promise.resolve({
      vector: [1, 0],
      embeddingVersion: 'quote-test-v1',
    }),
  ),
};
const error = (body: unknown, code: string) =>
  expect(body).toMatchObject({ error: { code } });
async function history(
  patch: Partial<typeof s.printHistory.$inferInsert> = {},
) {
  const id = randomUUID();
  const [row] = await context.db
    .insert(s.printHistory)
    .values({
      id,
      historyNo: `PH-${id.slice(0, 12)}`,
      printedDate: new Date('2026-10-01'),
      materialCode: 'STD_GREY',
      layerHeightMm: '0.1',
      quantity: 1,
      predictedPrintSeconds: 100,
      actualPrintSeconds: 120,
      predictedMaterialMm3: '1000',
      actualMaterialMm3: '1100',
      embedding: [1, 0],
      embeddingVersion: 'quote-test-v1',
      ...patch,
    })
    .returning();
  if (!row) throw new Error('출력이력 테스트 준비 실패');
  return row;
}

async function reviewTask(quoteId: string) {
  const [task] = await context.db
    .select()
    .from(s.reviewTasks)
    .where(eq(s.reviewTasks.quoteId, quoteId));
  return task;
}

describe('156 자동 견적 HTTP·DB 통합', () => {
  beforeAll(async () => {
    context = await createOrderAuthHarness((builder) =>
      builder.overrideProvider(ShapeEmbeddingProvider).useValue(provider),
    );
    await context.db.transaction((tx) =>
      writePolicySnapshot(tx, samplePricingPolicy, {}),
    );
  }, 30000);
  afterAll(async () => {
    await context?.close();
  });
  beforeEach(async () => {
    await context.db.delete(s.rateLimitCounters);
    provider.embeddingVersion = 'quote-test-v1';
    provider.embedShape
      .mockReset()
      .mockResolvedValue({ vector: [1, 0], embeddingVersion: 'quote-test-v1' });
    await context.db.delete(s.ragMatches);
    await context.db.delete(s.printHistory);
    await context.db
      .update(s.pricingPolicies)
      .set({ snapshot: samplePricingPolicy })
      .where(eq(s.pricingPolicies.status, 'ACTIVE'));
  });

  it.each([1, 100])(
    '수량 %i의 미리보기 안내와 확정 후 검토 중 안내를 구분한다',
    async (quantity) => {
      const f = await quoteFixture(context, 1, { quantity });
      await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
      const preview = estimateResult(
        (await quoteRequest(context, f, 'estimate').expect(200)).body,
      );
      expect(preview.reviewRequired).toBe(quantity === 100);
      expect(preview.reviewNotice).toBe(
        quantity === 100
          ? '이대로 견적을 받으면 운영자 확인으로 넘어가며, 확인하는 동안에는 견적을 수정하거나 구매할 수 없어요.'
          : null,
      );
      // 고객 화면 태그용 사유: 수량 상한은 그 품목 사유로 (2026-11-19)
      expect(preview.reviewReasons).toEqual(
        quantity === 100
          ? [
              {
                code: 'QUANTITY_LIMIT',
                itemNo: 1,
                ruleCode: null,
                threshold: null,
                limitKrw: null,
              },
            ]
          : [],
      );
      const [draft] = await context.db
        .select()
        .from(s.quotes)
        .where(eq(s.quotes.id, f.quote.id));
      expect(draft?.status).toBe('DRAFT');
      expect(await reviewTask(f.quote.id)).toBeUndefined();
      const finalized = quoteResult(
        (await quoteRequest(context, f, 'finalize').expect(201)).body,
      );
      const read = await request(context.app.getHttpServer())
        .get(`/api/v1/quotes/${f.quoteNo}`)
        .set('Authorization', f.customer.authorization)
        .expect(200);
      expect(quoteResult(read.body).review).toEqual(finalized.review);
      expect(finalized.review?.message ?? null).toBe(
        quantity === 100
          ? '운영자가 확인 중입니다. 확인이 끝나면 견적 결과를 안내해 드려요.'
          : null,
      );
    },
  );

  it('검토로 가는 견적 받기는 확인(acceptReview) 없이 409이고 아무것도 저장하지 않는다 (S15P31D110-286)', async () => {
    const f = await quoteFixture(context, 1, { quantity: 100 });
    await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    const refused = await quoteRequest(context, f, 'finalize', {}).expect(409);
    expect(refused.body).toMatchObject({
      error: {
        code: 'REVIEW_CONFIRMATION_REQUIRED',
        details: {
          reviewNotice:
            '이대로 견적을 받으면 운영자 확인으로 넘어가며, 확인하는 동안에는 견적을 수정하거나 구매할 수 없어요.',
          reviewItemNos: [1],
          reviewReasons: [
            {
              code: 'QUANTITY_LIMIT',
              itemNo: 1,
              ruleCode: null,
              threshold: null,
              limitKrw: null,
            },
          ],
        },
      },
    });
    const [draft] = await context.db
      .select()
      .from(s.quotes)
      .where(eq(s.quotes.id, f.quote.id));
    expect(draft).toMatchObject({ status: 'DRAFT', currentRevisionNo: null });
    expect(await reviewTask(f.quote.id)).toBeUndefined();

    // 409는 멱등성 키에 남지 않아 같은 키로 확인을 붙여 다시 보낼 수 있다
    const key = randomUUID();
    await quoteRequest(context, f, 'finalize', {}, key).expect(409);
    const accepted = quoteResult(
      (
        await quoteRequest(
          context,
          f,
          'finalize',
          { acceptReview: true },
          key,
        ).expect(201)
      ).body,
    );
    expect(accepted.status).toBe('IN_REVIEW');
    expect(accepted).toMatchObject({
      rejection: null,
      timeline: { repliedAt: null, interpretedAt: null },
    });
    const task = await reviewTask(f.quote.id);
    expect(accepted.timeline?.reviewRequestedAt).toBe(
      task?.createdAt.toISOString(),
    );

    // 검토가 필요 없는 견적은 확인 없이 그대로 받는다
    const plain = await quoteFixture(context, 1, { quantity: 1 });
    await measured(context, plain.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    expect(
      quoteResult(
        (await quoteRequest(context, plain, 'finalize').expect(201)).body,
      ),
    ).toMatchObject({
      status: 'QUOTED',
      timeline: { reviewRequestedAt: null, repliedAt: null },
    });
  });

  it('반려된 견적 조회에 고객용 반려 사유·회신 시각과 단계별 시각을 준다 (S15P31D110-286)', async () => {
    const f = await quoteFixture(context, 1, { quantity: 100 });
    await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    const before = new Date(Date.now() - 60_000);
    const later = new Date(Date.now() + 3_600_000);
    // 이 차수 전 성공한 해석만 센다 (진행 중·실패·이후 기록은 빼고)
    await context.db.insert(s.aiCallLogs).values([
      {
        id: randomUUID(),
        kind: 'INTERPRET',
        quoteId: f.quote.id,
        createdAt: before,
      },
      {
        id: randomUUID(),
        kind: 'INTERPRET',
        quoteId: f.quote.id,
        error: 'TIMEOUT',
      },
      {
        id: randomUUID(),
        kind: 'INTERPRET',
        quoteId: f.quote.id,
        createdAt: later,
      },
    ]);
    await quoteRequest(context, f, 'finalize', { acceptReview: true }).expect(
      201,
    );
    const task = await reviewTask(f.quote.id);
    const rejectedAt = new Date();
    await context.db
      .update(s.reviewTasks)
      .set({
        status: 'REJECTED',
        rejectionReason: '두께 0.3mm 벽은 출력 중 부러집니다',
        resolutionNote: '내부 메모: 고객 연락 이력 있음',
        resolvedAt: rejectedAt,
      })
      .where(eq(s.reviewTasks.id, task!.id));
    await context.db
      .update(s.quotes)
      .set({ status: 'REJECTED' })
      .where(eq(s.quotes.id, f.quote.id));
    const read = await request(context.app.getHttpServer())
      .get(`/api/v1/quotes/${f.quoteNo}`)
      .set('Authorization', f.customer.authorization)
      .expect(200);
    const detail = quoteResult(read.body);
    expect(detail).toMatchObject({
      status: 'REJECTED',
      review: null,
      rejection: {
        reason: '두께 0.3mm 벽은 출력 중 부러집니다',
        rejectedAt: rejectedAt.toISOString(),
      },
      timeline: {
        receivedAt: f.quote.createdAt.toISOString(),
        interpretedAt: before.toISOString(),
        reviewRequestedAt: task!.createdAt.toISOString(),
        repliedAt: rejectedAt.toISOString(),
      },
    });
    expect(JSON.stringify(read.body)).not.toContain('내부 메모');
  });

  it('받은 견적(QUOTED)의 미리보기는 조건 바꾸기 기준 안내를 준다', async () => {
    const f = await quoteFixture(context, 1, { quantity: 1 });
    await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    const quoted = quoteResult(
      (await quoteRequest(context, f, 'finalize').expect(201)).body,
    );
    expect(quoted.status).toBe('QUOTED');
    const preview = estimateResult(
      (
        await quoteRequest(context, f, 'estimate', {
          items: [
            {
              itemNo: 1,
              quantity: 100,
              materialCode: 'STD_GREY',
              finishCodes: [],
            },
          ],
        }).expect(200)
      ).body,
    );
    expect(preview.reviewRequired).toBe(true);
    expect(preview.reviewNotice).toBe(
      '이대로 조건을 바꾸면 운영자 확인으로 넘어가며, 확인하는 동안에는 견적을 수정하거나 구매할 수 없어요.',
    );
  });

  it('미리보기 품목에서 레이어 두께를 빼거나 null이면 저장값이 아니라 기본 두께로 계산한다', async () => {
    const f = await quoteFixture(context, 1, { quantity: 1 });
    await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    await context.db
      .update(s.quoteItems)
      .set({ layerHeightMm: '0.05' })
      .where(eq(s.quoteItems.quoteId, f.quote.id));
    const preview = async (items?: unknown[]) =>
      estimateResult(
        (
          await quoteRequest(
            context,
            f,
            'estimate',
            items ? { items } : undefined,
          ).expect(200)
        ).body,
      ).items[0]!;
    const options = {
      itemNo: 1,
      materialCode: 'STD_GREY',
      quantity: 1,
      finishCodes: [],
    };
    const saved = await preview();
    const omitted = await preview([options]);
    const cleared = await preview([{ ...options, layerHeightMm: null }]);
    expect(saved.options.layerHeightMm).toBe(0.05);
    expect(omitted.options.layerHeightMm).toBe(0.1);
    expect(cleared.options.layerHeightMm).toBe(0.1);
    expect(cleared.price).toEqual(omitted.price);
    expect(omitted.price).not.toEqual(saved.price);
  });

  it.each(unresolvedMaterialCases)(
    '미등록 재질=$unknown·분석 완료=$complete의 실제 검토 저장 사유를 정확히 구분한다',
    async ({ unknown, complete, reasons }) => {
      const f = await quoteFixture(context);
      await context.db
        .update(s.quoteItems)
        .set({
          materialCode: null,
          requestedMaterialText: unknown ? '마스터 외 재질' : null,
        })
        .where(eq(s.quoteItems.quoteId, f.quote.id));
      await context.db
        .update(s.quotes)
        .set({ needsReview: !unknown })
        .where(eq(s.quotes.id, f.quote.id));
      await measured(
        context,
        f.files[0]!, // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
        complete ? {} : { wallThicknessP01Mm: null },
      );
      const result = quoteResult(
        (await quoteRequest(context, f, 'finalize').expect(201)).body,
      );
      expect(result.status).toBe('IN_REVIEW');
      expect(result.items[0]?.dfm).toEqual({ verdict: null, checks: [] });
      expect((await reviewTask(f.quote.id))?.reasons).toEqual(reasons);
    },
  );

  it.each([
    { itemCount: 1, topK: 5, batches: 1 },
    { itemCount: 99, topK: 5, batches: 1 },
    { itemCount: 99, topK: 83, batches: 2 },
  ])(
    '$itemCount품목·RAG $topK건의 일괄 INSERT와 매개변수 한도·근거 연결을 보존한다',
    async ({ itemCount, topK, batches }) => {
      const policy = structuredClone(samplePricingPolicy);
      policy.settings.RAG.top_k = topK;
      await context.db
        .update(s.pricingPolicies)
        .set({ snapshot: policy })
        .where(eq(s.pricingPolicies.status, 'ACTIVE'));
      const f = await quoteFixture(context, itemCount, { quantity: 100 });
      for (const file of f.files) await measured(context, file);
      const matched: Awaited<ReturnType<typeof history>>[] = [];
      for (let i = 0; i < topK; i++) matched.push(await history());
      const spy = jest.spyOn(Client.prototype, 'query');
      let result: ReturnType<typeof quoteResult>;
      try {
        result = quoteResult(
          (await quoteRequest(context, f, 'finalize').expect(201)).body,
        );
        const tables = spy.mock.calls.flatMap((call) => {
          const first: unknown = call[0];
          let text = '';
          if (typeof first === 'string') text = first;
          else if (
            first !== null &&
            typeof first === 'object' &&
            'text' in first &&
            typeof first.text === 'string'
          )
            text = first.text;
          const table =
            /^insert into "(quote_revisions|quote_revision_items|dfm_results|rag_matches|review_tasks)"/i.exec(
              text,
            )?.[1];
          return table ? [table] : [];
        });
        expect(
          Object.fromEntries(
            [
              'quote_revisions',
              'quote_revision_items',
              'dfm_results',
              'rag_matches',
              'review_tasks',
            ].map((t) => [t, tables.filter((x) => x === t).length]),
          ),
        ).toEqual({
          quote_revisions: 1,
          quote_revision_items: 1,
          dfm_results: 1,
          rag_matches: batches,
          review_tasks: 1,
        });
      } finally {
        spy.mockRestore();
      }
      expect(result.items).toHaveLength(itemCount);
      expect(result.status).toBe('IN_REVIEW');
      const items = await context.db
        .select()
        .from(s.quoteRevisionItems)
        .where(eq(s.quoteRevisionItems.quoteId, f.quote.id));
      const checks = await context.db
        .select({ itemNo: s.quoteRevisionItems.itemNo, check: s.dfmResults })
        .from(s.dfmResults)
        .innerJoin(
          s.quoteRevisionItems,
          eq(s.quoteRevisionItems.id, s.dfmResults.quoteRevisionItemId),
        )
        .where(eq(s.quoteRevisionItems.quoteId, f.quote.id));
      const matches = await context.db
        .select({ itemNo: s.quoteRevisionItems.itemNo, match: s.ragMatches })
        .from(s.ragMatches)
        .innerJoin(
          s.quoteRevisionItems,
          eq(s.quoteRevisionItems.id, s.ragMatches.quoteRevisionItemId),
        )
        .where(eq(s.quoteRevisionItems.quoteId, f.quote.id));
      expect(items).toHaveLength(itemCount);
      expect(checks).toHaveLength(itemCount * 6);
      expect(matches).toHaveLength(itemCount * topK);
      const rankedIds = matched
        .toSorted((a, b) => a.historyNo.localeCompare(b.historyNo))
        .map((m) => m.id);
      for (const item of items) {
        expect(
          checks
            .filter((c) => c.itemNo === item.itemNo)
            .map((c) => c.check.ruleCode)
            .sort(),
        ).toEqual([
          'BUILD_VOLUME',
          'ENCLOSED_CAVITY',
          'MESH_ERROR',
          'MIN_FEATURE',
          'MIN_WALL',
          'OVERHANG',
        ]);
        const ranked = matches
          .filter((m) => m.itemNo === item.itemNo)
          .sort((a, b) => a.match.rank - b.match.rank);
        expect(ranked.map((m) => m.match.rank)).toEqual(
          Array.from({ length: topK }, (_, i) => i + 1),
        );
        expect(ranked.map((m) => m.match.printHistoryId)).toEqual(rankedIds);
        expect(
          result.items.find((r) => r.itemNo === item.itemNo)?.price?.lineTotal,
        ).toBe(item.lineTotalKrw);
      }
    },
    30000,
  );

  it.each([
    ['wallThicknessP01Mm', '-0.1'],
    ['minFeatureMm', '-0.1'],
    ['bboxXMm', '0'],
    ['volumeMm3', '0'],
    ['surfaceAreaMm2', '-1'],
    ['overhangRatio', '1.01'],
    ['wallThicknessP01Mm', 'NaN'],
  ] as const)(
    '비정상 DB 측정 %s=%s도 500 대신 안전하게 검토한다',
    async (field, value) => {
      const f = await quoteFixture(context);
      await measured(context, f.files[0]!, { [field]: value }); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
      const result = quoteResult(
        (await quoteRequest(context, f, 'finalize').expect(201)).body,
      );
      expect(result.status).toBe('IN_REVIEW');
      // 제작 검사 측정만 빠지면 가격은 먼저 내고 운영자 확인으로 보낸다 (2026-11-17)
      const inspection =
        field === 'wallThicknessP01Mm' || field === 'minFeatureMm';
      expect(result.items[0]?.calcStatus).toBe(
        inspection ? 'COMPUTED' : 'NOT_COMPUTED',
      );
      expect(result.items[0]?.price === null).toBe(!inspection);
      expect((await reviewTask(f.quote.id))?.reasons).toContainEqual({
        code: 'ANALYSIS_FAILED',
        itemNo: 1,
      });
    },
  );

  it.each([
    ['STD_GREY', '0.3999999999999999999', 'FAIL', '0.4'],
    ['STD_GREY', '0.4000000000000000001', 'WARN', '0.6'],
    ['STD_GREY', '0.5999999999999999999', 'WARN', '0.6'],
    ['STD_GREY', '0.6000000000000000001', 'PASS', '0.6'],
    ['CLEAR', '0.3999999999999999999', 'FAIL', '0.4'],
    ['CLEAR', '0.4', 'WARN', '0.6'],
    ['CLEAR', '0.5999999999999999999', 'WARN', '0.6'],
    ['CLEAR', '0.6', 'PASS', '0.6'],
    ['HIGH_TEMP', '0.3999999999999999999', 'FAIL', '0.4'],
    ['HIGH_TEMP', '0.4', 'WARN', '0.8'],
    ['HIGH_TEMP', '0.7999999999999999999', 'WARN', '0.8'],
    ['HIGH_TEMP', '0.8', 'PASS', '0.8'],
  ] as const)(
    '%s 벽 %s는 %s이며 반올림 전 근거를 DB에 보존한다',
    async (materialCode, wall, verdict, threshold) => {
      const f = await quoteFixture(context, 1, { materialCode });
      await measured(context, f.files[0]!, { wallThicknessP01Mm: wall }); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
      const result = quoteResult(
        (await quoteRequest(context, f, 'finalize').expect(201)).body,
      );
      expect(result.status).toBe(verdict === 'FAIL' ? 'IN_REVIEW' : 'QUOTED');
      expect(result.items[0]?.dfm.checks).toContainEqual(
        expect.objectContaining({ ruleCode: 'MIN_WALL', verdict }),
      );
      const [saved] = await context.db
        .select({ check: s.dfmResults })
        .from(s.dfmResults)
        .innerJoin(
          s.quoteRevisionItems,
          eq(s.dfmResults.quoteRevisionItemId, s.quoteRevisionItems.id),
        )
        .where(
          and(
            eq(s.quoteRevisionItems.quoteId, f.quote.id),
            eq(s.dfmResults.ruleCode, 'MIN_WALL'),
          ),
        );
      expect(saved?.check.measuredValue).toBe(wall);
      expect(saved?.check.threshold).toBe(threshold);
    },
  );

  it.each([
    [0, 'PASS'],
    [0.29999999999999993, 'PASS'],
    [0.3, 'PASS'],
    [0.30000000000000004, 'WARN'],
    [1, 'WARN'],
    [0.0031415926535897933, 'PASS'],
  ] as const)('오버행 %s의 API·DB 판정은 %s', async (ratio, verdict) => {
    const f = await quoteFixture(context);
    await measured(context, f.files[0]!, geometryMeasurement(undefined, ratio)); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    const result = quoteResult(
      (await quoteRequest(context, f, 'finalize').expect(201)).body,
    );
    expect(result.status).toBe('QUOTED');
    expect(result.items[0]?.dfm.checks).toContainEqual(
      expect.objectContaining({
        ruleCode: 'OVERHANG',
        verdict,
        measured: ratio,
      }),
    );
  });

  it.each([
    [{ x: 200, y: 125, z: 210 }, 'PASS'],
    [{ x: 200, y: 125, z: 210.00000000000003 }, 'FAIL'],
    [{ x: 200, y: 125.00000000000003, z: 100 }, 'WARN'],
    [{ x: 200.00000000000003, y: 125, z: 210 }, 'FAIL'],
    [{ x: 125, y: 200, z: 210 }, 'PASS'],
    [{ x: 100, y: 100, z: 220 }, 'FAIL'],
    [{ x: 150, y: 150, z: 100 }, 'WARN'],
  ] as const)('빌드 치수 %j의 실제 6방향 결과는 %s', async (bbox, verdict) => {
    const f = await quoteFixture(context);
    await measured(context, f.files[0]!, geometryMeasurement(bbox)); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    const result = quoteResult(
      (await quoteRequest(context, f, 'finalize').expect(201)).body,
    );
    expect(result.status).toBe(verdict === 'FAIL' ? 'IN_REVIEW' : 'QUOTED');
    expect(result.items[0]?.dfm.checks).toContainEqual(
      expect.objectContaining({ ruleCode: 'BUILD_VOLUME', verdict }),
    );
  });

  it.each([
    {
      name: '수리본 파일 없음',
      patch: {
        repairStatus: 'SUCCEEDED',
        measuredTarget: 'REPAIRED',
        outputStorageKey: null,
      },
      rule: 'MESH_ERROR',
      verdict: 'WARN',
    },
    {
      name: '수리본 대신 원본 측정',
      patch: {
        repairStatus: 'SUCCEEDED',
        measuredTarget: 'ORIGINAL',
        outputStorageKey: 'fixture/repaired.stl',
      },
      rule: 'MESH_ERROR',
      verdict: 'WARN',
    },
    {
      name: '수리 미수행인데 비밀폐',
      patch: { isWatertight: false },
      rule: 'MIN_WALL',
      verdict: 'PASS',
    },
    {
      name: '수리 미수행인데 자기교차',
      patch: { hasSelfIntersection: true },
      rule: 'MIN_WALL',
      verdict: 'PASS',
    },
    {
      name: '공동 측정 누락·벽 FAIL',
      patch: { hasEnclosedCavity: null, wallThicknessP01Mm: '0.3999' },
      rule: 'MIN_WALL',
      verdict: 'FAIL',
      priced: true,
    },
  ] satisfies {
    name: string;
    patch: Partial<typeof s.meshAnalyses.$inferInsert>;
    rule: string;
    verdict: string;
    priced?: boolean;
  }[])(
    '$name 은 자동 견적을 막고 확인된 판정을 보존한다',
    async ({ patch, rule, verdict, priced = false }) => {
      const f = await quoteFixture(context);
      await measured(context, f.files[0]!, patch); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
      const result = quoteResult(
        (await quoteRequest(context, f, 'finalize').expect(201)).body,
      );
      expect(result.status).toBe('IN_REVIEW');
      // 제작 검사 측정만 빠지면 가격은 먼저 내고 운영자 확인으로 보낸다 (2026-11-17)
      expect(result.items[0]?.price === null).toBe(!priced);
      expect(result.items[0]?.dfm.checks).toContainEqual(
        expect.objectContaining({ ruleCode: rule, verdict }),
      );
    },
  );

  it.each(['MM', 'INCH'] as const)(
    '%s 수리 성공과 여러 WARN은 계산을 허용하고 구매 시 동의가 필요하다',
    async (unit) => {
      const f = await quoteFixture(context);
      await context.db
        .update(s.uploadedFiles)
        .set({ unit })
        .where(eq(s.uploadedFiles.id, f.files[0]!.id));
      await measured(context, f.files[0]! /* NOSONAR 빼면 tsc 오류 */, {
        ...geometryMeasurement(undefined, 0.31),
        unit,
        repairStatus: 'SUCCEEDED',
        measuredTarget: 'REPAIRED',
        outputStorageKey: 'fixture/repaired-mm.stl',
        isWatertight: false,
        isManifold: false,
        hasSelfIntersection: true,
        wallThicknessP01Mm: '0.4',
        minFeatureMm: '0.2',
        hasEnclosedCavity: true,
      });
      const result = quoteResult(
        (await quoteRequest(context, f, 'finalize').expect(201)).body,
      );
      expect(result.status).toBe('QUOTED');
      expect(result.summary.partial).toBe(false);
      expect(
        result.items[0]?.dfm.checks.filter((c) => c.verdict === 'WARN'),
      ).toHaveLength(5);
      const response = await request(context.app.getHttpServer())
        .post('/api/v1/orders')
        .set('Authorization', f.customer.authorization)
        .set('Idempotency-Key', randomUUID())
        .send({ quoteNo: f.quoteNo, revisionNo: result.revisionNo })
        .expect(422);
      error(response.body, 'DFM_WARN_NOT_ACKNOWLEDGED');
      await request(context.app.getHttpServer())
        .post('/api/v1/orders')
        .set('Authorization', f.customer.authorization)
        .set('Idempotency-Key', randomUUID())
        .send({
          quoteNo: f.quoteNo,
          revisionNo: result.revisionNo,
          acknowledgeDfmWarnings: true,
        })
        .expect(201);
    },
  );

  const candidateCases = (
    [
      'QUEUED',
      'RUNNING',
      'FAILED',
      'PARTIAL',
      'WRONG_KEY',
      'WRONG_VERSION',
      'WRONG_UNIT',
      'NO_FINISHED_AT',
    ] as const
  ).flatMap((state) => [false, true].map((prior) => ({ state, prior })));
  it.each(candidateCases)(
    '새 분석 $state · 과거 완전 결과 $prior 의 선택·대기·검토',
    async ({ state, prior }) => {
      const f = await quoteFixture(context);
      const old = prior
        ? await measured(context, f.files[0]!, {}, new Date(Date.now() - 10000)) // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
        : null;
      const recent = await measured(
        context,
        f.files[0]!, // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
        state === 'PARTIAL' ? { minFeatureMm: null } : {},
      );
      const patch: Partial<typeof s.analysisJobs.$inferInsert> = {};
      if (state === 'QUEUED' || state === 'RUNNING' || state === 'FAILED')
        patch.status = state;
      if (state === 'WRONG_KEY') patch.analysisKey = 'wrong-fixture-key';
      if (state === 'WRONG_VERSION') patch.analyzerVersion = 'wrong-version';
      if (state === 'NO_FINISHED_AT') patch.finishedAt = null;
      if (Object.keys(patch).length)
        await context.db
          .update(s.analysisJobs)
          .set(patch)
          .where(eq(s.analysisJobs.id, recent.job.id));
      if (state === 'WRONG_UNIT')
        await context.db
          .update(s.meshAnalyses)
          .set({ unit: 'INCH' })
          .where(eq(s.meshAnalyses.id, recent.analysis.id));
      if (!prior && (state === 'QUEUED' || state === 'RUNNING')) {
        error(
          (await quoteRequest(context, f, 'finalize').expect(409)).body,
          'QUOTE_NOT_READY',
        );
      } else {
        const result = quoteResult(
          (await quoteRequest(context, f, 'finalize').expect(201)).body,
        );
        expect(result.status).toBe(prior ? 'QUOTED' : 'IN_REVIEW');
        const [item] = await context.db
          .select()
          .from(s.quoteRevisionItems)
          .where(eq(s.quoteRevisionItems.quoteId, f.quote.id));
        // 제작 검사 측정만 빠지면 가격은 먼저 내고 운영자 확인으로 보낸다 (2026-11-17)
        expect(item?.meshAnalysisId).toBe(
          old?.analysis.id ?? (state === 'PARTIAL' ? recent.analysis.id : null),
        );
      }
    },
  );

  it.each([
    [1, 1, false],
    [9, 1, false],
    [10, 0.95, false],
    [29, 0.95, false],
    [30, 0.9, false],
    [49, 0.9, false],
    [50, 0.85, false],
    [99, 0.85, false],
    [100, 0.85, true],
    [10000, 0.85, true],
  ] as const)(
    '수량 %s의 할인율 %s와 수량 검토 %s는 독립적이다',
    async (quantity, discount, review) => {
      const f = await quoteFixture(context, 1, { quantity });
      await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
      const result = quoteResult(
        (await quoteRequest(context, f, 'finalize').expect(201)).body,
      );
      expect(result.items[0]?.price?.quantityDiscountRate).toBe(discount);
      const reasons = (await reviewTask(f.quote.id))?.reasons ?? [];
      expect(reasons.some((r) => r.code === 'QUANTITY_LIMIT')).toBe(review);
    },
  );

  it.each([
    [57499, true],
    [57500, false],
    [57501, false],
  ] as const)(
    '레진 총량 57500mm³와 탱크 기준 %s의 초과 여부는 %s',
    async (limit, review) => {
      const policy = structuredClone(samplePricingPolicy);
      policy.settings.REVIEW.resin_tank_mm3 = limit;
      await context.db
        .update(s.pricingPolicies)
        .set({ snapshot: policy })
        .where(eq(s.pricingPolicies.status, 'ACTIVE'));
      const f = await quoteFixture(context);
      await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
      const result = quoteResult(
        (await quoteRequest(context, f, 'finalize').expect(201)).body,
      );
      expect(result.status).toBe(review ? 'IN_REVIEW' : 'QUOTED');
      expect(
        ((await reviewTask(f.quote.id))?.reasons ?? []).some(
          (r) => r.code === 'QUANTITY_LIMIT',
        ),
      ).toBe(review);
    },
  );

  it.each([-100, 0, 100])(
    '공급가 대비 금액 기준 %s원의 포함 경계를 적용한다',
    async (offset) => {
      const f = await quoteFixture(context);
      await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
      const preview = estimateResult(
        (await quoteRequest(context, f, 'estimate').expect(200)).body,
      );
      const policy = structuredClone(samplePricingPolicy);
      policy.settings.REVIEW.quote_total_krw_gte =
        preview.summary.total + offset;
      // 최소 주문 금액은 부가세 포함 합계 기준 (4차 QA 7번)
      policy.settings.PRICING.minimum_order_krw =
        preview.summary.totalWithVat + offset;
      await context.db
        .update(s.pricingPolicies)
        .set({ snapshot: policy })
        .where(eq(s.pricingPolicies.status, 'ACTIVE'));
      const result = quoteResult(
        (await quoteRequest(context, f, 'finalize').expect(201)).body,
      );
      expect(result.summary.total).toBe(preview.summary.total);
      expect(result.summary.minimumOrderMet).toBe(offset <= 0);
      expect(result.summary.shortfallKrw).toBe(Math.max(0, offset));
      expect(result.status).toBe(offset <= 0 ? 'IN_REVIEW' : 'QUOTED');
      expect(
        ((await reviewTask(f.quote.id))?.reasons ?? []).some(
          (r) => r.code === 'HIGH_AMOUNT',
        ),
      ).toBe(offset <= 0);
    },
  );

  it.each([-1, 0, 1])(
    '희망 납기와 예상 납기의 차이 %s일을 비교한다',
    async (days) => {
      const f = await quoteFixture(context);
      await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
      const preview = estimateResult(
        (await quoteRequest(context, f, 'estimate').expect(200)).body,
      );
      const date = new Date(`${preview.summary.expectedDueDate}T00:00:00Z`);
      date.setUTCDate(date.getUTCDate() + days);
      const result = quoteResult(
        (
          await quoteRequest(context, f, 'finalize', {
            requestedDueDate: date.toISOString().slice(0, 10),
            acceptReview: true,
          }).expect(201)
        ).body,
      );
      expect(result.status).toBe(days < 0 ? 'IN_REVIEW' : 'QUOTED');
      expect(
        ((await reviewTask(f.quote.id))?.reasons ?? []).some(
          (r) => r.code === 'DUE_DATE_TOO_SHORT',
        ),
      ).toBe(days < 0);
    },
  );

  const ragEdges = (
    [79999, 80000, 80001, 149999, 150000, 150001] as const
  ).flatMap((actual) =>
    (['time', 'material'] as const).map((kind) => ({ actual, kind })),
  );
  it.each(ragEdges)(
    'RAG $kind 원비율 $actual/100000이 경계여도 자른 계수로 자동 견적한다 (2026-11-19 결정)',
    async ({ actual, kind }) => {
      await history({
        predictedPrintSeconds: 100000,
        actualPrintSeconds: kind === 'time' ? actual : 100000,
        predictedMaterialMm3: '100000',
        actualMaterialMm3: kind === 'material' ? String(actual) : '100000',
      });
      const f = await quoteFixture(context);
      await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
      const result = quoteResult(
        (await quoteRequest(context, f, 'finalize').expect(201)).body,
      );
      // 경계(원값 ≤ 0.8 또는 ≥ 1.5)에 닿아도 검토로 보내지 않는다
      expect(result.status).toBe('QUOTED');
      expect(await reviewTask(f.quote.id)).toBeUndefined();
    },
  );

  it('3개 품목의 FAIL·미측정·WARN과 8개 검토 사유를 누락·중복 없이 보존한다', async () => {
    await history({ actualPrintSeconds: 80 });
    await history({
      materialCode: 'HIGH_TEMP',
      embeddingVersion: 'old-version',
    });
    const f = await quoteFixture(context, 3);
    const policy = structuredClone(samplePricingPolicy);
    policy.settings.REVIEW.quote_total_krw_gte = 1;
    await context.db
      .update(s.pricingPolicies)
      .set({ snapshot: policy })
      .where(eq(s.pricingPolicies.status, 'ACTIVE'));
    await context.db
      .update(s.quotes)
      .set({ needsReview: true, requestText: '의 료 총 기 용도' })
      .where(eq(s.quotes.id, f.quote.id));
    await context.db
      .update(s.quoteItems)
      .set({ quantity: 100 })
      .where(
        and(eq(s.quoteItems.quoteId, f.quote.id), eq(s.quoteItems.itemNo, 1)),
      );
    await context.db
      .update(s.quoteItems)
      .set({ materialCode: 'HIGH_TEMP' })
      .where(
        and(eq(s.quoteItems.quoteId, f.quote.id), eq(s.quoteItems.itemNo, 3)),
      );
    await measured(context, f.files[0]!, { wallThicknessP01Mm: '0.3999' }); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    await measured(context, f.files[1]! /* NOSONAR 빼면 tsc 오류 */, {
      wallThicknessP01Mm: null,
      minFeatureMm: null,
      measurementStatus: featureStatus('FAILED'),
    });
    await measured(context, f.files[2]!, { hasEnclosedCavity: true }); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    const key = randomUUID();
    const body = { requestedDueDate: '2000-01-01', acceptReview: true };
    const response = await quoteRequest(
      context,
      f,
      'finalize',
      body,
      key,
    ).expect(201);
    const result = quoteResult(response.body);
    expect(result.status).toBe('IN_REVIEW');
    // 제작 검사 측정만 빠지면 가격은 먼저 내고 운영자 확인으로 보낸다 (2026-11-17)
    expect(result.summary.partial).toBe(false);
    // 3번 품목은 출력 이력 검색 불가(옛 버전)뿐이라 검토 대상이 아니다 (RAG_UNAVAILABLE 사유 없앰, 2026-11-19)
    expect(result.review?.reviewItemNos).toEqual([1, 2]);
    expect(result.items.map((i) => i.price === null)).toEqual([
      false,
      false,
      false,
    ]);
    expect(result.items.map((i) => i.dfm.verdict)).toEqual([
      'FAIL',
      null,
      'WARN',
    ]);
    const task = await reviewTask(f.quote.id);
    const codes = task?.reasons.map((r) => r.code) ?? [];
    expect([...new Set(codes)].sort(byCodeUnit)).toEqual(
      [
        'DFM_FAIL',
        'QUANTITY_LIMIT',
        'ANALYSIS_FAILED',
        'AI_UNRESOLVED',
        'HIGH_AMOUNT',
        'DUE_DATE_TOO_SHORT',
        'KEYWORD',
        'PROHIBITED_KEYWORD',
      ].sort(byCodeUnit),
    );
    expect(
      new Set(task?.reasons.map((r) => `${r.code}:${r.itemNo ?? ''}`)).size,
    ).toBe(task?.reasons.length);
    expect(
      (await quoteRequest(context, f, 'finalize', body, key).expect(201)).body,
    ).toEqual(response.body);
    const [tasks] = await context.db
      .select({ n: count() })
      .from(s.reviewTasks)
      .where(eq(s.reviewTasks.quoteId, f.quote.id));
    expect(tasks?.n).toBe(1);
    error(
      (
        await request(context.app.getHttpServer())
          .post('/api/v1/orders')
          .set('Authorization', f.customer.authorization)
          .set('Idempotency-Key', randomUUID())
          .send({
            quoteNo: f.quoteNo,
            revisionNo: result.revisionNo,
            acknowledgeDfmWarnings: true,
          })
          .expect(409)
      ).body,
      'QUOTE_NOT_PURCHASABLE',
    );
  });

  it('비정상 새 측정보다 과거 완전 결과를 쓰고 잘못된 숫자를 덮어쓰지 않는다', async () => {
    const f = await quoteFixture(context);
    const old = await measured(
      context,
      f.files[0]!, // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
      {},
      new Date(Date.now() - 10000),
    );
    const bad = await measured(
      context,
      f.files[0]! /* NOSONAR 빼면 tsc 오류 */,
      {
        wallThicknessP01Mm: '-1',
      },
    );
    const result = quoteResult(
      (await quoteRequest(context, f, 'finalize').expect(201)).body,
    );
    expect(result.status).toBe('QUOTED');
    const [item] = await context.db
      .select()
      .from(s.quoteRevisionItems)
      .where(eq(s.quoteRevisionItems.quoteId, f.quote.id));
    const [row] = await context.db
      .select()
      .from(s.meshAnalyses)
      .where(eq(s.meshAnalyses.id, bad.analysis.id));
    expect(item?.meshAnalysisId).toBe(old.analysis.id);
    expect(row?.wallThicknessP01Mm).toBe('-1');
  });

  it('오버행이 비정상이어도 이미 측정한 벽 FAIL과 공동 WARN을 보존한다', async () => {
    const f = await quoteFixture(context);
    await measured(context, f.files[0]! /* NOSONAR 빼면 tsc 오류 */, {
      overhangRatio: '-1',
      wallThicknessP01Mm: '0.3999',
      hasEnclosedCavity: true,
    });
    const result = quoteResult(
      (await quoteRequest(context, f, 'finalize').expect(201)).body,
    );
    expect(result.items[0]).toMatchObject({
      calcStatus: 'NOT_COMPUTED',
      dfm: { verdict: 'FAIL' },
    });
    expect(result.items[0]?.dfm.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ruleCode: 'MIN_WALL', verdict: 'FAIL' }),
        expect.objectContaining({
          ruleCode: 'ENCLOSED_CAVITY',
          verdict: 'WARN',
        }),
      ]),
    );
    expect((await reviewTask(f.quote.id))?.reasons).toEqual(
      expect.arrayContaining([
        { code: 'ANALYSIS_FAILED', itemNo: 1 },
        { code: 'DFM_FAIL', itemNo: 1 },
      ]),
    );
  });

  it.each([
    'DISABLED',
    'INVITED',
    'DELETED',
    'TOKEN_CHANGED',
    'ROLE_CHANGED',
  ] as const)(
    '확정 후 계정 %s 변경 시 같은 키로 저장된 응답도 노출하지 않는다',
    async (change) => {
      const f = await quoteFixture(context);
      await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
      const key = randomUUID();
      await quoteRequest(context, f, 'finalize', {}, key).expect(201);
      await context.db
        .update(s.users)
        .set(accountChangePatch(change, 'OPERATOR'))
        .where(eq(s.users.id, f.customer.user.id));
      const status = change === 'ROLE_CHANGED' ? 403 : 401;
      const response = await quoteRequest(
        context,
        f,
        'finalize',
        {},
        key,
      ).expect(status);
      error(
        response.body,
        change === 'ROLE_CHANGED' ? 'FORBIDDEN' : 'UNAUTHORIZED',
      );
      const [rows] = await context.db
        .select({ n: count() })
        .from(s.quoteRevisions)
        .where(eq(s.quoteRevisions.quoteId, f.quote.id));
      expect(rows?.n).toBe(1);
    },
  );

  it.each(
    (['IN_REVIEW', 'ACCEPTED', 'REJECTED', 'EXPIRED'] as const).flatMap(
      (status) =>
        (['estimate', 'finalize'] as const).map((action) => ({
          status,
          action,
        })),
    ),
  )(
    '$status 견적의 $action 은 상태를 되돌리거나 새 리비전을 만들지 않는다',
    async ({ status, action }) => {
      const f = await quoteFixture(context);
      await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
      await context.db
        .update(s.quotes)
        .set({ status })
        .where(eq(s.quotes.id, f.quote.id));
      const expired = status === 'EXPIRED' && action === 'estimate';
      const response = await quoteRequest(context, f, action).expect(
        expired ? 410 : 409,
      );
      error(response.body, expired ? 'QUOTE_EXPIRED' : 'QUOTE_NOT_EDITABLE');
      const [rows] = await context.db
        .select({ n: count() })
        .from(s.quoteRevisions)
        .where(eq(s.quoteRevisions.quoteId, f.quote.id));
      expect(rows?.n).toBe(0);
    },
  );

  it.each([
    {
      name: '중복 품목 번호',
      items: [
        { itemNo: 1, quantity: 1, materialCode: 'STD_GREY', finishCodes: [] },
        { itemNo: 1, quantity: 1, materialCode: 'STD_GREY', finishCodes: [] },
      ],
      code: 'VALIDATION_FAILED',
    },
    {
      name: '다른 품목 번호',
      items: [
        { itemNo: 2, quantity: 1, materialCode: 'STD_GREY', finishCodes: [] },
      ],
      code: 'VALIDATION_FAILED',
    },
    {
      name: '미지원 재질',
      items: [
        { itemNo: 1, quantity: 1, materialCode: 'UNKNOWN', finishCodes: [] },
      ],
      code: 'VALIDATION_FAILED',
    },
    {
      name: '미지원 후공정',
      items: [
        {
          itemNo: 1,
          quantity: 1,
          materialCode: 'STD_GREY',
          finishCodes: ['UNKNOWN'],
        },
      ],
      code: 'VALIDATION_FAILED',
    },
    {
      name: '호환 안 되는 후공정',
      items: [
        {
          itemNo: 1,
          quantity: 1,
          materialCode: 'HIGH_TEMP',
          finishCodes: ['PAINTING'],
        },
      ],
      code: 'MATERIAL_FINISH_INCOMPATIBLE',
    },
    {
      name: '미지원 레이어',
      items: [
        {
          itemNo: 1,
          quantity: 1,
          materialCode: 'STD_GREY',
          finishCodes: [],
          layerHeightMm: 0.07,
        },
      ],
      code: 'VALIDATION_FAILED',
    },
  ])(
    '$name 입력을 거절하며 원래 주문 옵션을 보존한다',
    async ({ items, code }) => {
      const f = await quoteFixture(context);
      await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
      error(
        (await quoteRequest(context, f, 'estimate', { items }).expect(400))
          .body,
        code,
      );
      const [item] = await context.db
        .select()
        .from(s.quoteItems)
        .where(eq(s.quoteItems.quoteId, f.quote.id));
      expect(item).toMatchObject({
        quantity: 50,
        materialCode: 'STD_GREY',
        finishCodes: [],
      });
    },
  );

  it.each([
    'quote_revisions',
    'dfm_results',
    'rag_matches',
    'review_tasks',
    'quotes',
  ] as const)(
    '%s 쓰기 실패는 복합 검토·계산 결과를 전부 롤백하고 같은 키 재시도를 허용한다',
    async (table) => {
      const f = await quoteFixture(context, 1, { quantity: 100 });
      await measured(context, f.files[0]!, { wallThicknessP01Mm: '0.3999' }); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
      await history();
      const pool = context.app.get<Pool>(PG_POOL);
      const key = randomUUID();
      // 식별자는 고정된 테이블 목록만 사용하며 테스트 전용 DB에서 실행한다.
      await pool.query(
        "CREATE FUNCTION quote_matrix_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture matrix write failure'; END $$",
      );
      await pool.query(
        `CREATE TRIGGER quote_matrix_fail BEFORE ${table === 'quotes' ? 'UPDATE' : 'INSERT'} ON ${table} FOR EACH ROW EXECUTE FUNCTION quote_matrix_fail()`,
      );
      try {
        await quoteRequest(
          context,
          f,
          'finalize',
          { acceptReview: true },
          key,
        ).expect(500);
        const [quote] = await context.db
          .select()
          .from(s.quotes)
          .where(eq(s.quotes.id, f.quote.id));
        const [revisions] = await context.db
          .select({ n: count() })
          .from(s.quoteRevisions)
          .where(eq(s.quoteRevisions.quoteId, f.quote.id));
        const [items] = await context.db
          .select({ n: count() })
          .from(s.quoteRevisionItems)
          .where(eq(s.quoteRevisionItems.quoteId, f.quote.id));
        const [tasks] = await context.db
          .select({ n: count() })
          .from(s.reviewTasks)
          .where(eq(s.reviewTasks.quoteId, f.quote.id));
        expect(quote).toMatchObject({
          status: 'DRAFT',
          currentRevisionNo: null,
        });
        expect([revisions?.n, items?.n, tasks?.n]).toEqual([0, 0, 0]);
      } finally {
        await pool.query(`DROP TRIGGER quote_matrix_fail ON ${table}`);
        await pool.query('DROP FUNCTION quote_matrix_fail()');
      }
      expect(
        quoteResult(
          (
            await quoteRequest(
              context,
              f,
              'finalize',
              { acceptReview: true },
              key,
            ).expect(201)
          ).body,
        ).status,
      ).toBe('IN_REVIEW');
    },
  );

  it('일괄 품목 INSERT의 두 번째 행 실패도 선행 행·리비전을 전부 롤백한다', async () => {
    const f = await quoteFixture(context, 3);
    for (const file of f.files) await measured(context, file);
    const pool = context.app.get<Pool>(PG_POOL);
    await pool.query(
      "CREATE FUNCTION quote_batch_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.item_no = 2 THEN RAISE EXCEPTION 'fixture batch row failure'; END IF; RETURN NEW; END $$",
    );
    await pool.query(
      'CREATE TRIGGER quote_batch_fail BEFORE INSERT ON quote_revision_items FOR EACH ROW EXECUTE FUNCTION quote_batch_fail()',
    );
    const key = randomUUID();
    try {
      await quoteRequest(context, f, 'finalize', {}, key).expect(500);
      const [items] = await context.db
        .select({ n: count() })
        .from(s.quoteRevisionItems)
        .where(eq(s.quoteRevisionItems.quoteId, f.quote.id));
      const [revisions] = await context.db
        .select({ n: count() })
        .from(s.quoteRevisions)
        .where(eq(s.quoteRevisions.quoteId, f.quote.id));
      expect([items?.n, revisions?.n]).toEqual([0, 0]);
    } finally {
      await pool.query('DROP TRIGGER quote_batch_fail ON quote_revision_items');
      await pool.query('DROP FUNCTION quote_batch_fail()');
    }
    expect(
      quoteResult(
        (await quoteRequest(context, f, 'finalize', {}, key).expect(201)).body,
      ).items,
    ).toHaveLength(3);
  });

  it('미리보기는 저장하지 않고 확정·조회·주문 생성으로 이어진다', async () => {
    const f = await quoteFixture(context);
    const selected = await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    const preview = estimateResult(
      (await quoteRequest(context, f, 'estimate').expect(200)).body,
    );
    expect(preview.reviewRequired).toBe(false);
    const [none] = await context.db
      .select({ n: count() })
      .from(s.quoteRevisions)
      .where(eq(s.quoteRevisions.quoteId, f.quote.id));
    expect(none?.n).toBe(0);
    const result = quoteResult(
      (await quoteRequest(context, f, 'finalize').expect(201)).body,
    );
    expect(result.status).toBe('QUOTED');
    expect(result.summary).toEqual(preview.summary);
    expect(result.items[0]?.dfm.checks).toHaveLength(6);
    const [saved] = await context.db
      .select()
      .from(s.quoteRevisionItems)
      .where(eq(s.quoteRevisionItems.quoteId, f.quote.id));
    expect(saved?.meshAnalysisId).toBe(selected.analysis.id);
    const loaded = quoteResult(
      (
        await request(context.app.getHttpServer())
          .get(`/api/v1/quotes/${f.quoteNo}`)
          .set('Authorization', f.customer.authorization)
          .expect(200)
      ).body,
    );
    expect(loaded).toEqual(result);
    expect(loaded.items[0]?.price).not.toHaveProperty('materialCost');
    await request(context.app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', f.customer.authorization)
      .set('Idempotency-Key', randomUUID())
      .send({ quoteNo: f.quoteNo, revisionNo: result.revisionNo })
      .expect(201);
  });

  it('분석 미등록·진행 중에는 견적 받기를 대기시킨다', async () => {
    const f = await quoteFixture(context);
    const response = await quoteRequest(context, f, 'finalize').expect(409);
    error(response.body, 'QUOTE_NOT_READY');
  });

  it.each([
    ['미등록', null, 'QUEUED'],
    ['진행 중', 'RUNNING', 'RUNNING'],
  ] as const)(
    '미리보기는 분석 %s 품목만 금액 미정으로 두고 준비된 품목을 계산한다',
    async (_, jobStatus, shown) => {
      const f = await quoteFixture(context, 2);
      await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
      if (jobStatus) {
        const { job } = await measured(
          context,
          f.files[1]! /* NOSONAR 빼면 tsc 오류 */,
          {
            wallThicknessP01Mm: '0.1',
          },
        );
        await context.db
          .update(s.analysisJobs)
          .set({ status: jobStatus })
          .where(eq(s.analysisJobs.id, job.id));
      }
      const preview = estimateResult(
        (await quoteRequest(context, f, 'estimate').expect(200)).body,
      );
      expect(preview.items[0]).toMatchObject({
        calcStatus: 'COMPUTED',
        analysis: { status: 'SUCCEEDED' },
      });
      expect(preview.items[0]?.price?.lineTotal).toBeGreaterThan(0);
      // 진행 중 시도의 측정값(벽 FAIL)은 아직 보여 주지 않는다
      expect(preview.items[1]).toMatchObject({
        calcStatus: 'NOT_COMPUTED',
        price: null,
        analysis: { status: shown },
        dfm: { verdict: null, checks: [] },
      });
      expect(preview.summary).toMatchObject({
        partial: true,
        itemsTotal: preview.items[0]?.price?.lineTotal,
        expectedDueDate: null,
        minimumOrderMet: false,
      });
      // 분석 중인 품목을 ANALYSIS_FAILED 검토 사유로 세지 않는다
      expect(preview.reviewItemNos).not.toContain(2);
      error(
        (await quoteRequest(context, f, 'finalize').expect(409)).body,
        'QUOTE_NOT_READY',
      );
    },
  );

  it('미리보기 품목마다 그 품목만 견적 받을 때 합계(부가세 포함)를 준다 (안 보낸 품목까지 더한 summary와 따로)', async () => {
    const f = await quoteFixture(context, 2);
    for (const file of f.files) await measured(context, file);
    // 품목 1만 보내도 summary는 저장된 품목 2까지 더한 견적 전체다
    const preview = estimateResult(
      (
        await quoteRequest(context, f, 'estimate', {
          items: [
            {
              itemNo: 1,
              materialCode: 'STD_GREY',
              quantity: 1,
              finishCodes: [],
            },
          ],
        }).expect(200)
      ).body,
    );
    for (const item of preview.items) {
      expect(item.itemTotalWithVat).toBeGreaterThan(item.price!.lineTotal);
      expect(item.itemTotalWithVat).toBeLessThan(preview.summary.totalWithVat);
    }
  });

  it('미리보기는 재질·수량이 빈 품목을 금액 미정으로 두고 잘못된 값은 계속 거절한다', async () => {
    const f = await quoteFixture(context, 2);
    for (const file of f.files) await measured(context, file);
    await context.db
      .update(s.quoteItems)
      .set({ materialCode: null, quantity: null })
      .where(
        and(eq(s.quoteItems.quoteId, f.quote.id), eq(s.quoteItems.itemNo, 2)),
      );
    const preview = estimateResult(
      (await quoteRequest(context, f, 'estimate').expect(200)).body,
    );
    expect(preview.items[0]?.calcStatus).toBe('COMPUTED');
    expect(preview.items[1]).toMatchObject({
      calcStatus: 'NOT_COMPUTED',
      price: null,
      options: { materialCode: null, quantity: null },
    });
    expect(preview.summary.partial).toBe(true);
    // 그 품목만 견적 받을 때 합계: 금액이 있는 품목이 하나뿐이면 견적 합계와 같고, 금액이 없으면 null (QA 87번)
    expect(preview.items[0]?.itemTotalWithVat).toBe(
      preview.summary.totalWithVat,
    );
    expect(preview.items[1]?.itemTotalWithVat).toBeNull();
    error(
      (await quoteRequest(context, f, 'finalize').expect(400)).body,
      'VALIDATION_FAILED',
    );
    const invalid = await quoteRequest(context, f, 'estimate', {
      items: [
        { itemNo: 1, materialCode: 'NO_SUCH', quantity: 1, finishCodes: [] },
      ],
    }).expect(400);
    error(invalid.body, 'VALIDATION_FAILED');
    expect(invalid.body).toMatchObject({ error: { details: { itemNo: 1 } } });
  });

  it.each([
    ['wallThicknessP01Mm', '0.3999', 'IN_REVIEW', 'FAIL'],
    ['wallThicknessP01Mm', '0.4', 'QUOTED', 'WARN'],
    ['wallThicknessP01Mm', '0.6', 'QUOTED', 'PASS'],
    ['minFeatureMm', '0.2999', 'QUOTED', 'WARN'],
    ['minFeatureMm', '0.3', 'QUOTED', 'PASS'],
    ['wallThicknessP01Mm', null, 'IN_REVIEW', null],
    ['minFeatureMm', null, 'IN_REVIEW', null],
  ] as const)('%s=%s 경계·누락 → %s', async (field, value, status, verdict) => {
    const f = await quoteFixture(context);
    await measured(context, f.files[0]!, { [field]: value }); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    const result = quoteResult(
      (await quoteRequest(context, f, 'finalize').expect(201)).body,
    );
    expect(result.status).toBe(status);
    if (verdict) expect(result.items[0]?.dfm.verdict).toBe(verdict);
    else {
      // 제작 검사 측정만 빠지면 가격은 먼저 내고 운영자 확인으로 보낸다 (2026-11-17)
      expect(result.items[0]).toMatchObject({
        calcStatus: 'COMPUTED',
        dfm: { verdict: null },
      });
      expect(result.items[0]?.price).not.toBeNull();
    }
  });

  it('새 부분 성공보다 과거 완전 결과를 선택한다', async () => {
    const f = await quoteFixture(context);
    const old = await measured(
      context,
      f.files[0]!, // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
      {},
      new Date(Date.now() - 2000),
    );
    await measured(context, f.files[0]!, { minFeatureMm: null }); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    const result = quoteResult(
      (await quoteRequest(context, f, 'finalize').expect(201)).body,
    );
    expect(result.status).toBe('QUOTED');
    const [saved] = await context.db
      .select()
      .from(s.quoteRevisionItems)
      .where(eq(s.quoteRevisionItems.quoteId, f.quote.id));
    expect(saved?.meshAnalysisId).toBe(old.analysis.id);
  });

  describe('-208 측정 상태 v2·옛 결과 대체 금지', () => {
    const finalize = async (f: Awaited<ReturnType<typeof quoteFixture>>) =>
      quoteResult(
        (await quoteRequest(context, f, 'finalize').expect(201)).body,
      );

    it('옛 분석기 버전의 완전한 결과로 v2 미측정 결과를 대체하지 않는다', async () => {
      const f = await quoteFixture(context);
      await measured(
        context,
        f.files[0]!, // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
        { analyzerVersion: 'old-v1' },
        new Date(Date.now() - 2000),
      );
      const current = await measured(
        context,
        f.files[0]! /* NOSONAR 빼면 tsc 오류 */,
        {
          measurementStatus: wallStatus('NOT_RUN'),
        },
      );
      const result = await finalize(f);
      expect(result.status).toBe('IN_REVIEW');
      // 제작 검사 측정만 빠지면 가격은 먼저 내고 운영자 확인으로 보낸다 (2026-11-17)
      expect(result.items[0]?.calcStatus).toBe('COMPUTED');
      expect(result.items[0]?.price).not.toBeNull();
      expect((await reviewTask(f.quote.id))?.reasons).toContainEqual({
        code: 'ANALYSIS_FAILED',
        itemNo: 1,
      });
      const [saved] = await context.db
        .select()
        .from(s.quoteRevisionItems)
        .where(eq(s.quoteRevisionItems.quoteId, f.quote.id));
      // 가격은 현재 버전의 미측정 결과로 낸다. 옛 버전의 완전한 결과를 가리키지 않는다
      expect(saved).toMatchObject({
        calcStatus: 'COMPUTED',
        meshAnalysisId: current.analysis.id,
      });
      expect(saved?.breakdown).toMatchObject({
        measurementIssues: [
          {
            field: 'wallLocalMinMm',
            code: 'MEASUREMENT_NOT_RUN',
            reasonCode: 'LOCAL_WALL_FACE_LIMIT',
          },
        ],
      });
    });

    it.each([
      ['MODEL_TOO_COMPLEX', 'COMPLEX_MODEL'],
      ['ANALYZER_MEMORY_LIMIT', 'COMPLEX_MODEL'],
      ['ANALYZER_EXECUTION_FAILED', 'ANALYSIS_FAILED'],
    ])(
      '분석 작업이 %s로 끝나면 %s로 운영자 검토에 보낸다 (복잡한 모델)',
      async (lastError, code) => {
        const f = await quoteFixture(context);
        const recent = await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
        await context.db
          .update(s.analysisJobs)
          .set({ status: 'FAILED', failureReason: 'WORKER_ERROR', lastError })
          .where(eq(s.analysisJobs.id, recent.job.id));
        const result = await finalize(f);
        expect(result.status).toBe('IN_REVIEW');
        expect(result.items[0]?.price).toBeNull();
        const reasons = (await reviewTask(f.quote.id))?.reasons ?? [];
        expect(reasons).toContainEqual({ code, itemNo: 1 });
        // 같은 품목에 실패 사유를 겹쳐 넣지 않는다
        expect(reasons.map((r) => r.code)).not.toContain(
          code === 'COMPLEX_MODEL' ? 'ANALYSIS_FAILED' : 'COMPLEX_MODEL',
        );
      },
    );

    it('측정 90초를 다 써 국소 벽을 못 잰 결과는 가격을 내고 COMPLEX_MODEL로 검토한다', async () => {
      const f = await quoteFixture(context);
      await measured(context, f.files[0]! /* NOSONAR 빼면 tsc 오류 */, {
        measurementStatus: wallStatus('NOT_RUN', null, 'LOCAL_WALL_TIME_LIMIT'),
      });
      const result = await finalize(f);
      expect(result.status).toBe('IN_REVIEW');
      expect(result.items[0]?.calcStatus).toBe('COMPUTED');
      expect(result.items[0]?.price).not.toBeNull();
      const reasons = (await reviewTask(f.quote.id))?.reasons ?? [];
      expect(reasons).toContainEqual({ code: 'COMPLEX_MODEL', itemNo: 1 });
      expect(reasons.map((r) => r.code)).not.toContain('ANALYSIS_FAILED');
    });

    it('옛 버전 결과뿐이면 계산하지 않고 검토로 보낸다', async () => {
      const f = await quoteFixture(context);
      await measured(context, f.files[0]!, { analyzerVersion: 'old-v1' }); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
      const result = await finalize(f);
      expect(result.status).toBe('IN_REVIEW');
      expect(result.items[0]?.price).toBeNull();
    });

    it('v2 국소값으로 MIN_WALL을 판정하고 numeric을 그대로 보존한다', async () => {
      const f = await quoteFixture(context);
      await measured(context, f.files[0]! /* NOSONAR 빼면 tsc 오류 */, {
        measurementStatus: wallStatus('PROBED'),
        wallLocalMinMm: '0.3999999999999999999',
      });
      const result = await finalize(f);
      expect(result.status).toBe('IN_REVIEW');
      const wall = result.items[0]?.dfm.checks.find(
        (c) => c.ruleCode === 'MIN_WALL',
      );
      expect(wall).toMatchObject({ verdict: 'FAIL', threshold: 0.4 });
      const [saved] = await context.db
        .select({ check: s.dfmResults })
        .from(s.dfmResults)
        .innerJoin(
          s.quoteRevisionItems,
          eq(s.dfmResults.quoteRevisionItemId, s.quoteRevisionItems.id),
        )
        .where(
          and(
            eq(s.quoteRevisionItems.quoteId, f.quote.id),
            eq(s.dfmResults.ruleCode, 'MIN_WALL'),
          ),
        );
      expect(saved?.check.measuredValue).toBe('0.3999999999999999999');
    });

    it('제외 관측이 짧아도 검토하지 않고 MIN_WALL 안내(동의 없는 WARN)로 견적을 낸다', async () => {
      const f = await quoteFixture(context);
      await measured(context, f.files[0]! /* NOSONAR 빼면 tsc 오류 */, {
        measurementStatus: wallStatus('PROBED', 0.3),
        wallLocalMinMm: '1',
      });
      const result = await finalize(f);
      expect(result.status).toBe('QUOTED');
      expect(result.items[0]?.price).not.toBeNull();
      expect(
        result.items[0]?.dfm.checks.find((c) => c.ruleCode === 'MIN_WALL'),
      ).toMatchObject({ verdict: 'WARN', ackRequired: false });
      expect(await reviewTask(f.quote.id)).toBeUndefined();
      const [saved] = await context.db
        .select({ ackRequired: s.dfmResults.ackRequired })
        .from(s.dfmResults)
        .innerJoin(
          s.quoteRevisionItems,
          eq(s.dfmResults.quoteRevisionItemId, s.quoteRevisionItems.id),
        )
        .where(
          and(
            eq(s.quoteRevisionItems.quoteId, f.quote.id),
            eq(s.dfmResults.ruleCode, 'MIN_WALL'),
          ),
        );
      expect(saved?.ackRequired).toBe(false);
    });
  });

  it('시나리오 11: 3개 품목 중 하나만 수량 100이면 견적 전체 검토·그 품목만 검토 대상, 승인 뒤 QUOTED·유효기간 새로 시작', async () => {
    const f = await quoteFixture(context, 3);
    for (const file of f.files) await measured(context, file);
    await request(context.app.getHttpServer())
      .patch(`/api/v1/quotes/${f.quoteNo}/items/2`)
      .set('Authorization', f.customer.authorization)
      .send({ quantity: 100 })
      .expect(200);
    const result = quoteResult(
      (await quoteRequest(context, f, 'finalize').expect(201)).body,
    );
    expect(result.status).toBe('IN_REVIEW');
    expect(result.review?.reviewItemNos).toEqual([2]);
    const task = await reviewTask(f.quote.id);
    expect(task?.reasons).toContainEqual({ code: 'QUANTITY_LIMIT', itemNo: 2 });
    const staff = await registerAndLogin(context, 'OPERATOR');
    const approved = reviewResolutionResponseSchema.parse(
      (
        await request(context.app.getHttpServer())
          .post(`/api/v1/admin/review-tasks/${task!.publicId}/approve`)
          .set('Authorization', staff.authorization)
          .send({})
          .expect(200)
      ).body,
    );
    expect(approved.quote.status).toBe('QUOTED');
    const [quote] = await context.db
      .select({ expiresAt: s.quotes.expiresAt })
      .from(s.quotes)
      .where(eq(s.quotes.id, f.quote.id));
    const resolved = await reviewTask(f.quote.id);
    expect(quote!.expiresAt!.getTime() - resolved!.resolvedAt!.getTime()).toBe(
      14 * 24 * 3600 * 1000,
    );
  });

  it('시나리오 14: BUILD_VOLUME 회전 권고(WARN) 품목은 동의 없이 주문하면 422·견적 QUOTED 그대로, 새 키로 동의하면 그 품목만 경고 기록', async () => {
    const f = await quoteFixture(context, 2);
    await measured(
      context,
      f.files[0]!, // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
      geometryMeasurement({ x: 150, y: 150, z: 100 }),
    );
    await measured(context, f.files[1]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    const quote = quoteResult(
      (await quoteRequest(context, f, 'finalize').expect(201)).body,
    );
    expect(quote.status).toBe('QUOTED');
    const order = (key: string, acknowledgeDfmWarnings?: boolean) =>
      request(context.app.getHttpServer())
        .post('/api/v1/orders')
        .set('Authorization', f.customer.authorization)
        .set('Idempotency-Key', key)
        .send({
          quoteNo: f.quoteNo,
          revisionNo: quote.revisionNo,
          acknowledgeDfmWarnings,
        });
    const denied = await order(randomUUID()).expect(422);
    expect(denied.body).toMatchObject({
      error: {
        code: 'DFM_WARN_NOT_ACKNOWLEDGED',
        details: { items: [{ itemNo: 1, ruleCodes: ['BUILD_VOLUME'] }] },
      },
    });
    const [kept] = await context.db
      .select({ status: s.quotes.status })
      .from(s.quotes)
      .where(eq(s.quotes.id, f.quote.id));
    expect(kept?.status).toBe('QUOTED');
    const created = await order(randomUUID(), true).expect(201);
    const items = await context.db
      .select({ rules: s.orderItems.acknowledgedWarnRules })
      .from(s.orderItems)
      .innerJoin(s.orders, eq(s.orders.id, s.orderItems.orderId))
      .where(
        eq(s.orders.orderNo, (created.body as { orderNo: string }).orderNo),
      )
      .orderBy(s.orderItems.itemNo);
    expect(items.map((item) => item.rules)).toEqual([['BUILD_VOLUME'], []]);
  });

  it('2개 품목 중 1개 실패면 전체 검토, 정상 품목 가격은 보존한다', async () => {
    const f = await quoteFixture(context, 2);
    await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    await measured(context, f.files[1]!, { wallThicknessP01Mm: null }); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    const result = quoteResult(
      (await quoteRequest(context, f, 'finalize').expect(201)).body,
    );
    expect(result.status).toBe('IN_REVIEW');
    expect(result.review?.reviewItemNos).toEqual([2]);
    // 제작 검사 측정만 빠지면 가격은 먼저 내고 운영자 확인으로 보낸다 (2026-11-17)
    expect(result.summary.partial).toBe(false);
    expect(result.items[0]?.price).not.toBeNull();
    expect(result.items[1]?.price).not.toBeNull();
    const task = await reviewTask(f.quote.id);
    expect(task?.reasons).toContainEqual({
      code: 'ANALYSIS_FAILED',
      itemNo: 2,
    });
    expect(task?.expectedReplyAt).toBeInstanceOf(Date);
  });

  it('같은 키는 재생, 다른 본문은 거절하며 다른 키로도 이중 확정하지 않는다', async () => {
    const f = await quoteFixture(context);
    await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    const key = randomUUID();
    const first = await quoteRequest(context, f, 'finalize', {}, key).expect(
      201,
    );
    const replay = await quoteRequest(context, f, 'finalize', {}, key).expect(
      201,
    );
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body).toEqual(first.body);
    const conflict = await quoteRequest(
      context,
      f,
      'finalize',
      { requestedDueDate: '2099-01-01' },
      key,
    ).expect(409);
    error(conflict.body, 'IDEMPOTENCY_KEY_REUSED');
    error(
      (await quoteRequest(context, f, 'finalize', {}, randomUUID()).expect(409))
        .body,
      'QUOTE_NOT_EDITABLE',
    );
    const [rows] = await context.db
      .select({ n: count() })
      .from(s.quoteRevisions)
      .where(eq(s.quoteRevisions.quoteId, f.quote.id));
    expect(rows?.n).toBe(1);
  });

  it('다른 키로 동시 확정해도 리비전은 한 개만 만든다', async () => {
    const f = await quoteFixture(context);
    await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    const results = await Promise.all([
      quoteRequest(context, f, 'finalize', {}, randomUUID()),
      quoteRequest(context, f, 'finalize', {}, randomUUID()),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it('다른 고객의 견적과 직원의 확정 요청은 거절한다', async () => {
    const f = await quoteFixture(context);
    const other = await registerAndLogin(context);
    const denied = await request(context.app.getHttpServer())
      .post(`/api/v1/quotes/${f.quoteNo}/finalize`)
      .set('Authorization', other.authorization)
      .send({})
      .expect(404);
    error(denied.body, 'NOT_FOUND');
    const staff = await registerAndLogin(context, 'OPERATOR');
    await request(context.app.getHttpServer())
      .post(`/api/v1/quotes/${f.quoteNo}/finalize`)
      .set('Authorization', staff.authorization)
      .send({})
      .expect(403);
  });

  it.each([0, 10001, 1.5])('수량 %s는 400으로 거절한다', async (quantity) => {
    const f = await quoteFixture(context);
    await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    error(
      (
        await quoteRequest(context, f, 'estimate', {
          items: [
            { itemNo: 1, quantity, materialCode: 'STD_GREY', finishCodes: [] },
          ],
        }).expect(400)
      ).body,
      'VALIDATION_FAILED',
    );
  });

  it('옵션 미리보기는 원래 옵션을 바꾸지 않는다', async () => {
    const f = await quoteFixture(context);
    await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    const result = estimateResult(
      (
        await quoteRequest(context, f, 'estimate', {
          items: [
            {
              itemNo: 1,
              quantity: 99,
              materialCode: 'STD_GREY',
              finishCodes: [],
            },
          ],
        }).expect(200)
      ).body,
    );
    expect(result.items[0]?.options.quantity).toBe(99);
    const [item] = await context.db
      .select()
      .from(s.quoteItems)
      .where(eq(s.quoteItems.quoteId, f.quote.id));
    expect(item?.quantity).toBe(50);
  });

  it('수량 100개는 검토하고 최소 주문 미달은 견적은 제공한다', async () => {
    const f = await quoteFixture(context, 1, { quantity: 100 });
    await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    expect(
      quoteResult((await quoteRequest(context, f, 'finalize').expect(201)).body)
        .status,
    ).toBe('IN_REVIEW');
    const small = await quoteFixture(context, 1, { quantity: 1 });
    await measured(context, small.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    const result = quoteResult(
      (await quoteRequest(context, small, 'finalize').expect(201)).body,
    );
    expect(result.status).toBe('QUOTED');
    expect(result.summary.minimumOrderMet).toBe(false);
  });

  it('실제 pgvector 검색과 두 보정계수·불량 제외 근거를 저장한다', async () => {
    const normal = await history();
    const defect = await history({ defect: true, actualPrintSeconds: 900 });
    await history({ materialCode: 'CLEAR', actualPrintSeconds: 9999 });
    const f = await quoteFixture(context);
    await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    const result = quoteResult(
      (await quoteRequest(context, f, 'finalize').expect(201)).body,
    );
    expect(result.status).toBe('QUOTED');
    const [item] = await context.db
      .select()
      .from(s.quoteRevisionItems)
      .where(eq(s.quoteRevisionItems.quoteId, f.quote.id));
    expect(item).toMatchObject({
      ragTimeFactor: '1.2000',
      ragMaterialFactor: '1.1000',
    });
    const matches = await context.db
      .select()
      .from(s.ragMatches)
      .where(eq(s.ragMatches.quoteRevisionItemId, item!.id));
    expect(matches).toHaveLength(2);
    expect(matches.find((m) => m.printHistoryId === normal.id)?.excluded).toBe(
      false,
    );
    expect(matches.find((m) => m.printHistoryId === defect.id)?.excluded).toBe(
      true,
    );
    const staff = await registerAndLogin(context, 'OPERATOR');
    const detail = quoteResult(
      (
        await request(context.app.getHttpServer())
          .get(`/api/v1/quotes/${f.quoteNo}`)
          .set('Authorization', staff.authorization)
          .expect(200)
      ).body,
    );
    expect(detail.items[0]?.price?.ragTimeFactor).toBe(1.2);
    expect(result.items[0]?.price).not.toHaveProperty('ragTimeFactor');
  });

  it.each([80, 150])(
    'RAG 시간계수 경계 %s/100도 검토하지 않는다',
    async (actualPrintSeconds) => {
      await history({ actualPrintSeconds });
      const f = await quoteFixture(context);
      await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
      const result = quoteResult(
        (await quoteRequest(context, f, 'finalize').expect(201)).body,
      );
      expect(result.status).toBe('QUOTED');
      expect(await reviewTask(f.quote.id)).toBeUndefined();
    },
  );

  it('같은 재질 이력은 있지만 다른 버전·차원뿐이면 계수 1.0으로 자동 견적한다', async () => {
    await history({ embeddingVersion: 'old-version' });
    await history({ embedding: [1, 0, 0] });
    const f = await quoteFixture(context);
    await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    const result = quoteResult(
      (await quoteRequest(context, f, 'finalize').expect(201)).body,
    );
    expect(result.status).toBe('QUOTED');
    expect(await reviewTask(f.quote.id)).toBeUndefined();
  });

  it('누락 임베딩은 잠금 밖에서 생성하고 버전이 맞는 결과만 쓴다', async () => {
    await history();
    const f = await quoteFixture(context);
    await measured(context, f.files[0]! /* NOSONAR 빼면 tsc 오류 */, {
      embedding: null,
      embeddingVersion: null,
    });
    const result = quoteResult(
      (await quoteRequest(context, f, 'finalize').expect(201)).body,
    );
    expect(provider.embedShape).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('QUOTED');
  });

  it('임베딩 생성 실패는 검토 없이 계수 1.0으로 견적하고 경고 로그를 남긴다 (2026-11-19)', async () => {
    await history();
    const f = await quoteFixture(context);
    await measured(context, f.files[0]! /* NOSONAR 빼면 tsc 오류 */, {
      embedding: null,
      embeddingVersion: null,
    });
    provider.embedShape.mockRejectedValueOnce(
      new Error('fixture-only failure'),
    );
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    try {
      const result = quoteResult(
        (await quoteRequest(context, f, 'finalize').expect(201)).body,
      );
      expect(result.status).toBe('QUOTED');
      expect(await reviewTask(f.quote.id)).toBeUndefined();
      // 이력 없음(검색 가능 · 1.0)과 달리 검색 불가로 남는다
      expect(
        warn.mock.calls.some((call) =>
          String(call[0]).startsWith('RAG_UNAVAILABLE'),
        ),
      ).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  it('잘못된 회전 방향도 500 대신 검토로 보낸다', async () => {
    const f = await quoteFixture(context);
    await measured(context, f.files[0]! /* NOSONAR 빼면 tsc 오류 */, {
      orientations: [
        {
          code: 'UNKNOWN',
          bboxMm: { x: 40, y: 20, z: 30 },
          overhangRatio: 0.1,
        },
      ],
    });
    const result = quoteResult(
      (await quoteRequest(context, f, 'finalize').expect(201)).body,
    );
    expect(result.status).toBe('IN_REVIEW');
    expect(result.items[0]?.calcStatus).toBe('NOT_COMPUTED');
  });

  it('부분 측정 결과로 임베딩을 생성하지 않는다', async () => {
    const f = await quoteFixture(context);
    await measured(context, f.files[0]! /* NOSONAR 빼면 tsc 오류 */, {
      wallThicknessP01Mm: null,
      embedding: null,
      embeddingVersion: null,
    });
    const result = quoteResult(
      (await quoteRequest(context, f, 'finalize').expect(201)).body,
    );
    expect(result.status).toBe('IN_REVIEW');
    expect(provider.embedShape).not.toHaveBeenCalled();
  });

  it('분석 대기는 미확정 옵션보다 먼저 안내하고 완료 후에는 필수 입력을 검증한다', async () => {
    const f = await quoteFixture(context, 1, { quantity: null });
    error(
      (await quoteRequest(context, f, 'finalize').expect(409)).body,
      'QUOTE_NOT_READY',
    );
    await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    error(
      (await quoteRequest(context, f, 'finalize').expect(400)).body,
      'VALIDATION_FAILED',
    );
  });

  it('유효하지 않은 파일은 다른 품목의 분석 대기보다 먼저 거절한다', async () => {
    const f = await quoteFixture(context, 2);
    await context.db
      .update(s.uploadedFiles)
      .set({ status: 'INVALID' })
      .where(eq(s.uploadedFiles.id, f.files[1]!.id));
    error(
      (await quoteRequest(context, f, 'finalize').expect(422)).body,
      'FILE_INVALID',
    );
  });

  it.each([
    [{ status: 'UPLOADING' as const, storageKey: null }, 409, 'FILE_NOT_READY'],
    [
      { status: 'INVALID' as const, deletedAt: new Date() },
      410,
      'FILE_DELETED',
    ],
  ] as const)(
    '파일 상태가 겹치면 기존 오류 우선순위를 지킨다: %s',
    async (patch, status, code) => {
      const f = await quoteFixture(context);
      await context.db
        .update(s.uploadedFiles)
        .set(patch)
        .where(eq(s.uploadedFiles.id, f.files[0]!.id));
      error(
        (await quoteRequest(context, f, 'finalize').expect(status)).body,
        code,
      );
    },
  );

  it('운영자 수동 가격은 미계산 상태여도 표시하고 금액 미정으로 분류하지 않는다', async () => {
    const f = await quoteFixture(context);
    await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    const initial = quoteResult(
      (await quoteRequest(context, f, 'finalize').expect(201)).body,
    );
    // 132번 조정 API 구현과 별개로, 이미 저장된 MANUAL 스냅샷의 조회 계약을 검증한다.
    await context.db
      .update(s.quoteRevisionItems)
      .set({
        calcStatus: 'NOT_COMPUTED',
        pricingSource: 'MANUAL',
        materialCostKrw: null,
        machineCostKrw: null,
        finishCostKrw: null,
        costKrw: null,
        marginKrw: null,
        marginRate: null,
      })
      .where(eq(s.quoteRevisionItems.quoteId, f.quote.id));
    const loaded = quoteResult(
      (
        await request(context.app.getHttpServer())
          .get(`/api/v1/quotes/${f.quoteNo}`)
          .set('Authorization', f.customer.authorization)
          .expect(200)
      ).body,
    );
    expect(loaded.items[0]?.price).toEqual(initial.items[0]?.price);
    expect(loaded.items[0]?.calcStatus).toBe('NOT_COMPUTED');
    expect(loaded.items[0]?.pricingSource).toBe('MANUAL');
    expect(loaded.summary.partial).toBe(false);
    expect(loaded.summary.minimumOrderMet).toBe(
      initial.summary.minimumOrderMet,
    );
  });

  it('승인된 견적의 미리보기에서는 이전 AI 검토 표시를 다시 적용하지 않는다', async () => {
    const f = await quoteFixture(context);
    await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    await quoteRequest(context, f, 'finalize').expect(201);
    await context.db
      .update(s.quotes)
      .set({ needsReview: true, requestText: '총기' })
      .where(eq(s.quotes.id, f.quote.id));
    const result = estimateResult(
      (await quoteRequest(context, f, 'estimate').expect(200)).body,
    );
    expect(result.reviewRequired).toBe(false);
  });

  it('RAG SQL 실패도 업무 트랜잭션을 중단시키지 않고 계수 1.0으로 저장한다', async () => {
    const f = await quoteFixture(context);
    await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    const pool = context.app.get<Pool>(PG_POOL);
    await pool.query(
      'ALTER TABLE print_history RENAME TO quote_test_hidden_history',
    );
    try {
      const result = quoteResult(
        (await quoteRequest(context, f, 'finalize').expect(201)).body,
      );
      expect(result.status).toBe('QUOTED');
      expect(await reviewTask(f.quote.id)).toBeUndefined();
    } finally {
      await pool.query(
        'ALTER TABLE quote_test_hidden_history RENAME TO print_history',
      );
    }
  });

  it('미세 피처 NOT_RUN은 경고로 자동 견적하고 구매 시 그 경고에 동의받는다 (S15P31D110-243)', async () => {
    const f = await quoteFixture(context);
    const { analysis } = await measured(
      context,
      f.files[0]! /* NOSONAR 빼면 tsc 오류 */,
      {
        minFeatureMm: null,
        measurementStatus: featureStatus('NOT_RUN'),
      },
    );
    const result = quoteResult(
      (await quoteRequest(context, f, 'finalize').expect(201)).body,
    );
    expect(result.status).toBe('QUOTED');
    expect(result.items[0]?.calcStatus).toBe('COMPUTED');
    expect(
      result.items[0]?.dfm.checks.find((c) => c.ruleCode === 'MIN_FEATURE'),
    ).toMatchObject({ verdict: 'WARN', measured: null, threshold: 0.3 });
    const [saved] = await context.db
      .select()
      .from(s.quoteRevisionItems)
      .where(eq(s.quoteRevisionItems.quoteId, f.quote.id));
    expect(saved).toMatchObject({
      meshAnalysisId: analysis.id,
      dfmVerdict: 'WARN',
    });
    const order = (acknowledgeDfmWarnings?: boolean) =>
      request(context.app.getHttpServer())
        .post('/api/v1/orders')
        .set('Authorization', f.customer.authorization)
        .set('Idempotency-Key', randomUUID())
        .send({
          quoteNo: f.quoteNo,
          revisionNo: result.revisionNo,
          acknowledgeDfmWarnings,
        });
    error((await order().expect(422)).body, 'DFM_WARN_NOT_ACKNOWLEDGED');
    await order(true).expect(201);
    const [created] = await context.db
      .select({ id: s.orders.id })
      .from(s.orders)
      .where(eq(s.orders.quoteId, f.quote.id));
    const items = await context.db
      .select({ rules: s.orderItems.acknowledgedWarnRules })
      .from(s.orderItems)
      .where(eq(s.orderItems.orderId, created!.id));
    expect(items).toEqual([{ rules: ['MIN_FEATURE'] }]);
  });

  it.each([
    [
      '뺀 핀 없음 → 안내·동의 제외',
      { state: 'NOT_NEEDED', p01State: 'NOT_APPLIED', minimumPinWidthMm: null },
      false,
      '가는 부분은 벽 두께 검사에서 함께 확인했어요',
    ],
    [
      '0.145mm 핀 → 경고·동의',
      { state: 'APPLIED', p01State: 'APPLIED', minimumPinWidthMm: 0.145 },
      true,
      '약 0.2mm 이하로 가는 부분이 있어요',
    ],
  ])(
    '미세 피처 NOT_RUN + 핀 분리 %s (S15P31D110-331)',
    async (_name, pinSplit, ack, text) => {
      const f = await quoteFixture(context);
      await measured(context, f.files[0]! /* NOSONAR 빼면 tsc 오류 */, {
        minFeatureMm: null,
        measurementStatus: featureStatus('NOT_RUN'),
        pinSplit,
      });
      const estimate = estimateResult(
        (await quoteRequest(context, f, 'estimate').expect(200)).body,
      );
      const result = quoteResult(
        (await quoteRequest(context, f, 'finalize').expect(201)).body,
      );
      for (const quote of [estimate, result]) {
        const checks = quote.items[0]!.dfm.checks;
        expect(checks.find((c) => c.ruleCode === 'MIN_FEATURE')).toMatchObject({
          verdict: 'WARN',
          measured: null,
          ackRequired: ack,
        });
        expect(
          checks.find((c) => c.ruleCode === 'MIN_FEATURE')?.explanation,
        ).toContain(text);
        // 다른 항목은 PASS라 동의 대상이 아니다
        expect(
          checks.filter((c) => c.ruleCode !== 'MIN_FEATURE' && c.ackRequired),
        ).toEqual([]);
      }
      expect(result.items[0]?.dfm.verdict).toBe('WARN');
      const order = request(context.app.getHttpServer())
        .post('/api/v1/orders')
        .set('Authorization', f.customer.authorization)
        .set('Idempotency-Key', randomUUID())
        .send({ quoteNo: f.quoteNo, revisionNo: result.revisionNo });
      if (ack) {
        error((await order.expect(422)).body, 'DFM_WARN_NOT_ACKNOWLEDGED');
        return;
      }
      await order.expect(201);
      const [created] = await context.db
        .select({ id: s.orders.id, at: s.orders.dfmWarnAcknowledgedAt })
        .from(s.orders)
        .where(eq(s.orders.quoteId, f.quote.id));
      expect(created?.at).toBeNull();
      const items = await context.db
        .select({ rules: s.orderItems.acknowledgedWarnRules })
        .from(s.orderItems)
        .where(eq(s.orderItems.orderId, created!.id));
      expect(items).toEqual([{ rules: [] }]);
    },
  );

  it.each(['FAILED', 'NONE_DETECTED'] as const)(
    '검증되지 않은 %s는 자동 견적으로 통과시키지 않는다',
    async (state) => {
      const f = await quoteFixture(context);
      const { analysis } = await measured(
        context,
        f.files[0]! /* NOSONAR 빼면 tsc 오류 */,
        {
          minFeatureMm: null,
          measurementStatus: {
            schemaVersion: 1,
            minFeatureMm: {
              state,
              method: null,
              reasonCode: 'NOT_VERIFIED',
              evidence: null,
            },
          },
        },
      );
      const result = quoteResult(
        (await quoteRequest(context, f, 'finalize').expect(201)).body,
      );
      expect(result.status).toBe('IN_REVIEW');
      // 제작 검사 측정만 빠지면 가격은 먼저 내고 운영자 확인으로 보낸다 (2026-11-17)
      expect(result.items[0]?.calcStatus).toBe('COMPUTED');
      // 견적에 쓴 결과가 가격과 출력 파일을 정한다 (ERD 4.10)
      const [saved] = await context.db
        .select()
        .from(s.quoteRevisionItems)
        .where(eq(s.quoteRevisionItems.quoteId, f.quote.id));
      expect(saved).toMatchObject({
        meshAnalysisId: analysis.id,
        outputMeshAnalysisId: analysis.id,
      });
    },
  );

  it('수리 실패 시 가격은 없지만 알려진 DFM FAIL과 위험 키워드를 함께 보존한다', async () => {
    const f = await quoteFixture(context);
    await context.db
      .update(s.quotes)
      .set({ requestText: '총기 부품 제작' })
      .where(eq(s.quotes.id, f.quote.id));
    await measured(context, f.files[0]! /* NOSONAR 빼면 tsc 오류 */, {
      repairStatus: 'FAILED',
      volumeMm3: null,
    });
    const result = quoteResult(
      (await quoteRequest(context, f, 'finalize').expect(201)).body,
    );
    expect(result.items[0]).toMatchObject({
      calcStatus: 'NOT_COMPUTED',
      price: null,
    });
    expect(result.items[0]?.dfm.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ruleCode: 'MESH_ERROR', verdict: 'FAIL' }),
      ]),
    );
    const task = await reviewTask(f.quote.id);
    expect(task?.reasons).toEqual(
      expect.arrayContaining([
        { code: 'DFM_FAIL', itemNo: 1 },
        { code: 'ANALYSIS_FAILED', itemNo: 1 },
        { code: 'PROHIBITED_KEYWORD' },
      ]),
    );
  });

  it('되물음 미확정은 옵션 미완성 상태로 검토에 저장한다', async () => {
    const f = await quoteFixture(context, 1, { quantity: null });
    await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    await context.db
      .update(s.quotes)
      .set({ needsReview: true })
      .where(eq(s.quotes.id, f.quote.id));
    const result = quoteResult(
      (await quoteRequest(context, f, 'finalize').expect(201)).body,
    );
    expect(result.status).toBe('IN_REVIEW');
    expect(result.items[0]?.price).toBeNull();
  });

  it('비회원 검토는 로그인 요구 후 아무 리비전도 남기지 않는다', async () => {
    const f = await quoteFixture(context, 1, { quantity: 100 });
    await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    const guestId = randomUUID();
    const token = randomUUID();
    await context.db.insert(s.guestSessions).values({
      id: guestId,
      tokenHash: sha256Hex(token),
      expiresAt: new Date(Date.now() + 86400000),
    });
    await context.db.transaction(async (tx) => {
      await tx
        .update(s.uploadedFiles)
        .set({ ownerId: null, guestSessionId: guestId })
        .where(eq(s.uploadedFiles.id, f.files[0]!.id));
      await tx
        .update(s.quotes)
        .set({ customerId: null, guestSessionId: guestId })
        .where(eq(s.quotes.id, f.quote.id));
    });
    const response = await request(context.app.getHttpServer())
      .post(`/api/v1/quotes/${f.quoteNo}/finalize`)
      .set('Cookie', `orinu_guest=${token}`)
      .set('X-Requested-With', 'XMLHttpRequest')
      .send({})
      .expect(401);
    error(response.body, 'LOGIN_REQUIRED');
    const [rows] = await context.db
      .select({ n: count() })
      .from(s.quoteRevisions)
      .where(eq(s.quoteRevisions.quoteId, f.quote.id));
    expect(rows?.n).toBe(0);
  });

  it('리비전 품목 저장 실패 시 전체 롤백하고 같은 키 재시도로 복구한다', async () => {
    const f = await quoteFixture(context);
    await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    const pool = context.app.get<Pool>(PG_POOL);
    await pool.query(
      "CREATE FUNCTION quote_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.quote_id::text = TG_ARGV[0] THEN RAISE EXCEPTION 'fixture write failure'; END IF; RETURN NEW; END $$",
    );
    // 트리거 인자는 테스트 UUID만 사용한다. 외부 요청·사용자 입력을 SQL 식별자로 넣지 않는다.
    await pool.query(
      `CREATE TRIGGER quote_test_fail BEFORE INSERT ON quote_revision_items FOR EACH ROW EXECUTE FUNCTION quote_test_fail('${f.quote.id}')`,
    );
    const key = randomUUID();
    try {
      await quoteRequest(context, f, 'finalize', {}, key).expect(500);
      const [rows] = await context.db
        .select({ n: count() })
        .from(s.quoteRevisions)
        .where(eq(s.quoteRevisions.quoteId, f.quote.id));
      const [quote] = await context.db
        .select()
        .from(s.quotes)
        .where(eq(s.quotes.id, f.quote.id));
      expect(rows?.n).toBe(0);
      expect(quote?.status).toBe('DRAFT');
    } finally {
      await pool.query('DROP TRIGGER quote_test_fail ON quote_revision_items');
      await pool.query('DROP FUNCTION quote_test_fail()');
    }
    expect(
      quoteResult(
        (await quoteRequest(context, f, 'finalize', {}, key).expect(201)).body,
      ).status,
    ).toBe('QUOTED');
  });
});
