import { randomUUID } from 'node:crypto';
import { and, asc, count, eq } from 'drizzle-orm';
import request, { type Response } from 'supertest';
import type { ErrorBody } from '../src/common/api-error';
import * as s from '../src/db/schema';
import { writePolicySnapshot } from '../src/db/seed/import-policy';
import { NotificationSender } from '../src/notifications/notification-sender';
import { ShapeEmbeddingProvider } from '../src/quotes/quote-rag.service';
import {
  reviewResolutionResponseSchema,
  reviewTaskDetailResponseSchema,
} from '../src/review/review-task.schema';
import {
  createOrderAuthHarness,
  registerAndLogin,
  type OrderAuthHarness,
  type OrderLogin,
} from './support/order-auth.fixture';
import { samplePricingPolicy } from './support/pricing-policy.sample';
import {
  estimateResult,
  measured,
  quoteFixture,
  quoteRequest,
  quoteResult,
} from './support/quote-calculation.fixture';

/** 검토 큐 조정 API (docs/api.md 6장, docs/erd.md 4.15). 검토 건은 실제 견적 받기로 만든다 */
const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;
const code = (res: Response) => (res.body as ErrorBody).error.code;
const details = (res: Response) => (res.body as ErrorBody).error.details;
const DAY = 86_400_000;

describeIfDb('견적 검토 조정 API (e2e)', () => {
  let context: OrderAuthHarness;
  let operator: OrderLogin;
  const provider = {
    embeddingVersion: 'quote-test-v1',
    embedShape: jest.fn(() =>
      Promise.resolve({ vector: [1, 0], embeddingVersion: 'quote-test-v1' }),
    ),
  };
  const http = () => request(context.app.getHttpServer());
  const adjust = (
    taskId: string,
    body: object,
    authorization = operator.authorization,
  ) =>
    http()
      .post(`/api/v1/admin/review-tasks/${taskId}/adjust`)
      .set('Authorization', authorization)
      .send(body);
  const reason = '수리 실패 품목은 수동 단가로 확정';
  const manual = {
    options: { materialCode: 'STD_GREY', quantity: 50, finishCodes: [] },
    unitPrice: 3000,
    leadTimeBusinessDays: 7,
    orientation: 'X_UP',
  };

  /** 분석이 끝까지 실패한 파일 (계산 가능한 결과 없음, 대기 중도 아님) */
  async function failedJob(file: typeof s.uploadedFiles.$inferSelect) {
    const id = randomUUID();
    await context.db.insert(s.analysisJobs).values({
      id,
      fileId: file.id,
      trigger: 'UPLOAD',
      analyzerVersion: 'fixture-v1',
      status: 'FAILED',
      failureReason: 'WORKER_ERROR',
      finishedAt: new Date(),
      queueDeadlineAt: new Date(Date.now() + 1_800_000),
      jobDeadlineAt: new Date(Date.now() + 5_400_000),
    });
    await context.db
      .update(s.uploadedFiles)
      .set({ currentAnalysisJobId: id })
      .where(eq(s.uploadedFiles.id, file.id));
  }

  /** 고객이 실제 API로 견적을 받아 검토 건을 만든다. failed = 분석 실패 품목 번호 */
  async function inReview(
    options: { count?: number; quantity?: number; failed?: number[] } = {},
  ) {
    const f = await quoteFixture(context, options.count ?? 1, {
      quantity: options.quantity ?? 50,
    });
    const analyses = [];
    for (const [index, file] of f.files.entries())
      if (options.failed?.includes(index + 1)) await failedJob(file);
      else analyses.push((await measured(context, file)).analysis);
    const result = quoteResult(
      (await quoteRequest(context, f, 'finalize').expect(201)).body,
    );
    expect(result.status).toBe('IN_REVIEW');
    const [task] = await context.db
      .select()
      .from(s.reviewTasks)
      .where(eq(s.reviewTasks.quoteId, f.quote.id));
    if (!task) throw new Error('검토 건이 없습니다');
    return { ...f, analyses, taskId: task.publicId };
  }
  const revisionItems = async (quoteId: string, revisionNo: number) =>
    context.db
      .select({ item: s.quoteRevisionItems })
      .from(s.quoteRevisionItems)
      .innerJoin(
        s.quoteRevisions,
        eq(s.quoteRevisions.id, s.quoteRevisionItems.quoteRevisionId),
      )
      .where(
        and(
          eq(s.quoteRevisions.quoteId, quoteId),
          eq(s.quoteRevisions.revisionNo, revisionNo),
        ),
      )
      .orderBy(asc(s.quoteRevisionItems.itemNo))
      .then((rows) => rows.map((r) => r.item));
  const revisionCount = async (quoteId: string) =>
    (
      await context.db
        .select({ n: count() })
        .from(s.quoteRevisions)
        .where(eq(s.quoteRevisions.quoteId, quoteId))
    )[0]!.n;
  const quoteOf = async (quoteId: string) =>
    (
      await context.db.select().from(s.quotes).where(eq(s.quotes.id, quoteId))
    )[0]!;
  const taskOf = async (taskId: string) =>
    (
      await context.db
        .select()
        .from(s.reviewTasks)
        .where(eq(s.reviewTasks.publicId, taskId))
    )[0]!;

  beforeAll(async () => {
    context = await createOrderAuthHarness((builder) =>
      builder.overrideProvider(ShapeEmbeddingProvider).useValue(provider),
    );
    await context.db.transaction((tx) =>
      writePolicySnapshot(tx, samplePricingPolicy, {}),
    );
    operator = await registerAndLogin(context, 'OPERATOR');
  }, 30000);
  afterAll(async () => {
    await context?.close();
  });
  beforeEach(async () => {
    await context.db.delete(s.rateLimitCounters);
  });

  it('재분석 결과로 조정 모드를 갱신하고 접수 당시 리비전과 사유를 보존한다', async () => {
    const f = await inReview({ count: 2, failed: [1] });
    const detail = async () =>
      reviewTaskDetailResponseSchema.parse(
        (
          await http()
            .get(`/api/v1/admin/review-tasks/${f.taskId}`)
            .set('Authorization', operator.authorization)
            .expect(200)
        ).body,
      );

    const before = await detail();
    expect(before.items[0]).toMatchObject({
      calcStatus: 'NOT_COMPUTED',
      adjustmentMode: 'MANUAL',
      analysisUpdateAvailable: false,
    });
    expect(before.reasons).toContainEqual(
      expect.objectContaining({ code: 'ANALYSIS_FAILED', itemNo: 1 }),
    );

    // 워커가 재분석 결과를 저장한 상태를 만든다.
    const { analysis } = await measured(context, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    const after = await detail();
    expect(after.reasons).toEqual(before.reasons);
    expect(after.revision).toEqual(before.revision);
    expect(after.items[0]).toMatchObject({
      calcStatus: 'NOT_COMPUTED',
      adjustmentMode: 'ENGINE',
      analysisUpdateAvailable: true,
      analysis: { status: 'SUCCEEDED' },
    });
    expect(after.items[1]).toMatchObject({
      adjustmentMode: 'ENGINE',
      analysisUpdateAvailable: false,
    });
    expect(await revisionCount(f.quote.id)).toBe(1);

    await adjust(f.taskId, {
      items: [],
      reason: '재분석 결과로 가격을 다시 계산',
    }).expect(200);
    expect((await revisionItems(f.quote.id, 2))[0]).toMatchObject({
      calcStatus: 'COMPUTED',
      pricingSource: 'ENGINE',
      meshAnalysisId: analysis.id,
      quantity: 50,
    });
  });

  it('계산한 품목은 엔진으로, 계산 못 한 품목은 수동 단가로 운영자 리비전을 만들고 QUOTED + 조정 메일', async () => {
    const f = await inReview({ count: 2, failed: [2] });
    const res = await adjust(f.taskId, {
      items: [
        {
          itemNo: 2,
          ...manual,
          options: { ...manual.options, finishCodes: ['SANDING'] },
        },
      ],
      reason,
      note: '내부 메모',
    }).expect(200);
    const body = reviewResolutionResponseSchema.parse(res.body);
    expect(body).toMatchObject({
      taskId: f.taskId,
      status: 'ADJUSTED',
      quote: { quoteNo: f.quoteNo, status: 'QUOTED' },
    });
    const expires = new Date(body.quote.expiresAt!).getTime(); // NOSONAR 단언을 빼면 tsc 오류(strictNullChecks)
    expect(Math.abs(expires - (Date.now() + 14 * DAY))).toBeLessThan(60_000);

    const [revision] = await context.db
      .select()
      .from(s.quoteRevisions)
      .where(
        and(
          eq(s.quoteRevisions.quoteId, f.quote.id),
          eq(s.quoteRevisions.revisionNo, 2),
        ),
      );
    expect(revision).toMatchObject({
      createdByType: 'OPERATOR',
      createdBy: operator.user.id,
      changeReason: reason,
    });
    const [engine, priced] = await revisionItems(f.quote.id, 2);
    expect(engine).toMatchObject({
      calcStatus: 'COMPUTED',
      pricingSource: 'ENGINE',
      meshAnalysisId: f.analyses[0]!.id,
    });
    expect(engine!.costKrw).not.toBeNull();
    expect(priced).toMatchObject({
      calcStatus: 'NOT_COMPUTED',
      pricingSource: 'MANUAL',
      unitPriceKrw: 3000,
      lineFixedCostKrw: 2000, // 필수 BASIC
      lineTotalKrw: 3000 * 50 + 2000,
      leadTimeBusinessDays: 7,
      orientation: 'X_UP',
      finishCodes: ['SUPPORT_REMOVAL', 'SANDING', 'BASIC'],
      costKrw: null,
      marginKrw: null,
      meshAnalysisId: null,
      outputMeshAnalysisId: null,
    });
    expect(Number(priced!.quantityDiscountRate)).toBe(1);
    const itemsTotal = engine!.lineTotalKrw! + priced!.lineTotalKrw!;
    const total = Math.round(itemsTotal / 100) * 100;
    expect(revision).toMatchObject({
      itemsTotalKrw: itemsTotal,
      totalKrw: total,
      vatKrw: Math.round(total * 0.1),
      leadTimeBusinessDays: Math.max(engine!.leadTimeBusinessDays!, 7), // NOSONAR 단언을 빼면 tsc 오류(strictNullChecks)
    });

    expect(await quoteOf(f.quote.id)).toMatchObject({
      status: 'QUOTED',
      currentRevisionNo: 2,
    });
    expect(await taskOf(f.taskId)).toMatchObject({
      status: 'ADJUSTED',
      resolvedBy: operator.user.id,
      resolutionNote: '내부 메모',
    });

    // 조정 메일: 새 리비전 금액·조정 사유, 운영자 메모는 빼고
    const [notification] = await context.db
      .select()
      .from(s.notifications)
      .where(eq(s.notifications.quoteId, f.quote.id));
    expect(notification).toMatchObject({
      template: 'QUOTE_ADJUSTED',
      dedupeKey: `QUOTE_REVIEWED:${f.quote.id}:2`,
    });
    const mail = await context.app
      .get(NotificationSender)
      .render(notification!); // NOSONAR 단언을 빼면 tsc 오류(strictNullChecks)
    expect(mail?.text).toContain(`사유: ${reason}`);
    expect(mail?.text).toContain(
      `${(total + Math.round(total * 0.1)).toLocaleString('ko-KR')}원`,
    );
    expect(mail?.text).not.toContain('내부 메모');

    // 고객 화면: 수동 단가도 단가·합계는 보이고 원가는 없다
    const view = quoteResult(
      (
        await http()
          .get(`/api/v1/quotes/${f.quoteNo}`)
          .set('Authorization', f.customer.authorization)
          .expect(200)
      ).body,
    );
    expect(view.summary.partial).toBe(false);
    expect(view.items[1]).toMatchObject({
      pricingSource: 'MANUAL',
      price: {
        unitPrice: 3000,
        quantityDiscountRate: 1,
        lineFixedCost: 2000,
        lineTotal: 152000,
      },
    });
    expect(view.items[1]!.price).not.toHaveProperty('cost');

    // 처리된 건은 요청 내용(없는 품목 번호)보다 409가 먼저
    for (const items of [[], [{ itemNo: 9 }]]) {
      const again = await adjust(f.taskId, { items, reason }).expect(409);
      expect(code(again)).toBe('REVIEW_ALREADY_RESOLVED');
    }
  });

  it('계산한 품목에 옵션·단가를 주면 엔진 판정은 두고 가격만 MANUAL, 작업용 품목도 운영자 옵션으로', async () => {
    const f = await inReview({ quantity: 100 }); // QUANTITY_LIMIT
    await context.db
      .update(s.quoteItems)
      .set({ requestedFinishText: '금도금' })
      .where(eq(s.quoteItems.quoteId, f.quote.id));
    await adjust(f.taskId, {
      items: [
        {
          itemNo: 1,
          options: {
            materialCode: 'STD_GREY',
            quantity: 20,
            finishCodes: ['SANDING'],
          },
          unitPrice: 5000,
        },
      ],
      reason,
    }).expect(200);

    const [item] = await revisionItems(f.quote.id, 2);
    expect(item).toMatchObject({
      calcStatus: 'COMPUTED',
      pricingSource: 'MANUAL',
      quantity: 20,
      unitPriceKrw: 5000,
      lineFixedCostKrw: 2000,
      lineTotalKrw: 5000 * 20 + 2000,
      leadTimeBusinessDays: 6, // 표준 5 + 표면 연마 1
      costKrw: null,
      ragTimeFactor: null,
      requestedFinishText: null,
      meshAnalysisId: f.analyses[0]!.id,
      outputMeshAnalysisId: f.analyses[0]!.id,
    });
    expect(item!.orientation).not.toBeNull();
    // 조정 전 엔진 값은 breakdown에만
    expect(item!.breakdown).toMatchObject({
      unitPrice: expect.any(Number) as number,
      cost: expect.any(Number) as number,
    });
    const checks = await context.db
      .select()
      .from(s.dfmResults)
      .where(eq(s.dfmResults.quoteRevisionItemId, item!.id));
    expect(checks.length).toBeGreaterThan(0);

    const [working] = await context.db
      .select()
      .from(s.quoteItems)
      .where(eq(s.quoteItems.quoteId, f.quote.id));
    expect(working).toMatchObject({
      quantity: 20,
      finishCodes: ['SANDING'],
      requestedFinishText: null,
    });
    // 수동 단가 견적의 미리보기는 검토 대상(MANUAL_PRICE_CHANGE). 수량이 20이라 QUANTITY_LIMIT는 없다
    const preview = estimateResult(
      (await quoteRequest(context, f, 'estimate').expect(200)).body,
    );
    expect(preview).toMatchObject({
      reviewRequired: true,
      reviewItemNos: [],
      reviewReasons: [
        {
          code: 'MANUAL_PRICE_CHANGE',
          itemNo: null,
          ruleCode: null,
          threshold: null,
          limitKrw: null,
        },
      ],
    });
  });

  it('권한·없는 건, items가 비면 현재 옵션으로 다시 계산, 동시에 두 번 보내면 하나만 성공', async () => {
    const f = await inReview({ quantity: 100 });
    await http()
      .post(`/api/v1/admin/review-tasks/${f.taskId}/adjust`)
      .send({ items: [], reason })
      .expect(401);
    await adjust(
      f.taskId,
      { items: [], reason },
      f.customer.authorization,
    ).expect(403);
    expect(
      code(await adjust('rvt_none', { items: [], reason }).expect(404)),
    ).toBe('NOT_FOUND');

    const results = await Promise.all([
      adjust(f.taskId, { items: [], reason }),
      adjust(f.taskId, { items: [], reason }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(
      code(results.find((r) => r.status === 409)! /* NOSONAR 빼면 tsc 오류 */),
    ).toBe('REVIEW_ALREADY_RESOLVED');
    expect(await revisionCount(f.quote.id)).toBe(2);
    // 수량 100이어도(QUANTITY_LIMIT) 검토 사유를 다시 보지 않고 엔진 가격으로 확정
    expect((await revisionItems(f.quote.id, 2))[0]).toMatchObject({
      quantity: 100,
      pricingSource: 'ENGINE',
    });
    expect((await quoteOf(f.quote.id)).status).toBe('QUOTED');
  });

  it('금지어 사유가 있으면 조정 409이고 아무것도 바꾸지 않는다 (결정 A2)', async () => {
    const f = await inReview({ quantity: 100 });
    const task = await taskOf(f.taskId);
    await context.db
      .update(s.reviewTasks)
      .set({ reasons: [...task.reasons, { code: 'PROHIBITED_KEYWORD' }] })
      .where(eq(s.reviewTasks.id, task.id));
    const res = await adjust(f.taskId, {
      items: [{ itemNo: 99, ...manual }],
      reason,
    }).expect(409);
    // 품목 번호 검사(400)보다 먼저 거부한다
    expect(code(res)).toBe('PROHIBITED_KEYWORD_REJECT_ONLY');
    expect(await revisionCount(f.quote.id)).toBe(1);
    expect((await taskOf(f.taskId)).status).toBe('OPEN');
    expect((await quoteOf(f.quote.id)).status).toBe('IN_REVIEW');
  });

  it('요청 검증 실패는 400이고 아무것도 바꾸지 않는다', async () => {
    const f = await inReview({ count: 2, failed: [2] });
    const item2 = { itemNo: 2, ...manual };
    const cases: [object, string, number | undefined][] = [
      [{ items: [item2], reason: '' }, 'VALIDATION_FAILED', undefined],
      [
        { items: [item2, { itemNo: 9 }], reason },
        'VALIDATION_FAILED',
        undefined,
      ],
      [{ items: [item2, item2], reason }, 'VALIDATION_FAILED', undefined],
      [
        { items: [{ ...item2, unitPrice: 0 }], reason },
        'VALIDATION_FAILED',
        undefined,
      ],
      [{ items: [], reason }, 'VALIDATION_FAILED', 2], // 계산 못 한 품목을 빠뜨림
      [
        { items: [{ ...item2, orientation: undefined }], reason },
        'VALIDATION_FAILED',
        2,
      ],
      [
        { items: [item2, { itemNo: 1, leadTimeBusinessDays: 3 }], reason },
        'VALIDATION_FAILED',
        1, // 계산한 품목의 납기는 엔진이 정함
      ],
      [
        {
          items: [
            { ...item2, options: { ...manual.options, materialCode: 'NOPE' } },
          ],
          reason,
        },
        'VALIDATION_FAILED',
        2,
      ],
      [
        {
          items: [
            { ...item2, options: { ...manual.options, layerHeightMm: 0.2 } },
          ],
          reason,
        },
        'VALIDATION_FAILED',
        2,
      ],
      [
        {
          items: [
            {
              ...item2,
              options: { ...manual.options, finishCodes: ['CLEAR_COAT'] },
            },
          ],
          reason,
        },
        'MATERIAL_FINISH_INCOMPATIBLE',
        2,
      ],
    ];
    for (const [body, error, itemNo] of cases) {
      const res = await adjust(f.taskId, body).expect(400);
      expect(code(res)).toBe(error);
      if (itemNo !== undefined) expect(details(res)).toMatchObject({ itemNo });
    }
    // 요청 원문이 남은 품목을 옵션 없이 두면 400
    await context.db
      .update(s.quoteItems)
      .set({ requestedMaterialText: '투명 PC' })
      .where(
        and(eq(s.quoteItems.quoteId, f.quote.id), eq(s.quoteItems.itemNo, 1)),
      );
    expect(
      details(await adjust(f.taskId, { items: [item2], reason }).expect(400)),
    ).toMatchObject({ itemNo: 1 });

    expect((await taskOf(f.taskId)).status).toBe('OPEN');
    expect((await quoteOf(f.quote.id)).status).toBe('IN_REVIEW');
    expect(await revisionCount(f.quote.id)).toBe(1);
  });

  it('파일 삭제 410·INVALID 422·분석 중 409·mm 출력 파일 없는 INCH 409, 수리 실패 결과의 mm 파일이 있으면 조정된다', async () => {
    const f = await inReview({ count: 2, failed: [2] });
    const [first, second] = f.files;
    const body = { items: [{ itemNo: 2, ...manual }], reason };
    const file = (
      id: string,
      patch: Partial<typeof s.uploadedFiles.$inferInsert>,
    ) =>
      context.db
        .update(s.uploadedFiles)
        .set(patch)
        .where(eq(s.uploadedFiles.id, id));

    await file(first!.id, { deletedAt: new Date() });
    let res = await adjust(f.taskId, body).expect(410);
    expect([code(res), details(res)]).toEqual(['FILE_DELETED', { itemNo: 1 }]);
    await file(first!.id, { deletedAt: null, status: 'INVALID' });
    res = await adjust(f.taskId, body).expect(422);
    expect([code(res), details(res)]).toEqual(['FILE_INVALID', { itemNo: 1 }]);
    await file(first!.id, { status: 'UPLOADED' });

    const running = randomUUID();
    await context.db.insert(s.analysisJobs).values({
      id: running,
      fileId: second!.id,
      trigger: 'OPERATOR_REANALYZE',
      analyzerVersion: 'fixture-v1',
      status: 'RUNNING',
      queueDeadlineAt: new Date(Date.now() + 1_800_000),
      jobDeadlineAt: new Date(Date.now() + 5_400_000),
    });
    await file(second!.id, { currentAnalysisJobId: running });
    res = await adjust(f.taskId, body).expect(409);
    expect([code(res), details(res)]).toEqual([
      'QUOTE_NOT_READY',
      { itemNos: [2] },
    ]);
    await context.db
      .update(s.analysisJobs)
      .set({
        status: 'FAILED',
        failureReason: 'WORKER_ERROR',
        finishedAt: new Date(),
      })
      .where(eq(s.analysisJobs.id, running));

    await file(second!.id, { unit: 'INCH' });
    res = await adjust(f.taskId, body).expect(409);
    expect([code(res), details(res)]).toEqual([
      'UNIT_CONVERSION_REQUIRED',
      { itemNo: 2 },
    ]);
    expect((await taskOf(f.taskId)).status).toBe('OPEN');

    // 수리에 실패했지만 mm 출력 파일을 만든 결과 → 그 결과가 출력 파일을 정한다 (ERD 4.10)
    const { analysis } = await measured(
      context,
      second! /* NOSONAR 빼면 tsc 오류 */,
      {
        unit: 'INCH',
        repairStatus: 'FAILED',
        measuredTarget: 'ORIGINAL',
        isWatertight: false,
        outputStorageKey: `out/${second!.id}.stl`,
      },
    );
    await adjust(f.taskId, body).expect(200);
    const [, item] = await revisionItems(f.quote.id, 2);
    expect(item).toMatchObject({
      calcStatus: 'NOT_COMPUTED',
      pricingSource: 'MANUAL',
      meshAnalysisId: null,
      outputMeshAnalysisId: analysis.id,
      dfmVerdict: 'FAIL',
    });
  });

  it('측정 미완료 INCH 품목도 그 결과로 가격을 내고 mm 파일로 조정된다 (ERD 4.10)', async () => {
    const f = await inReview({ count: 2, failed: [2] });
    const second = f.files[1]!;
    await context.db
      .update(s.uploadedFiles)
      .set({ unit: 'INCH' })
      .where(eq(s.uploadedFiles.id, second.id));
    // 워커가 미세 피처 계산 실패를 성공으로 저장한 결과 (S15P31D110-219). 수리본·mm 파일은 있다
    const { analysis } = await measured(context, second, {
      unit: 'INCH',
      measuredTarget: 'REPAIRED',
      repairStatus: 'SUCCEEDED',
      outputStorageKey: `out/${second.id}.stl`,
      minFeatureMm: null,
      measurementStatus: {
        schemaVersion: 1,
        minFeatureMm: {
          state: 'FAILED',
          method: null,
          reasonCode: 'FEATURE_COMPUTATION_FAILED',
          evidence: null,
        },
      },
    });

    await adjust(f.taskId, {
      items: [{ itemNo: 2, ...manual }],
      reason,
    }).expect(200);
    const [, item] = await revisionItems(f.quote.id, 2);
    // 제작 검사 측정만 빠지면 가격은 먼저 내고 운영자 확인으로 보낸다 (2026-11-17)
    expect(item).toMatchObject({
      calcStatus: 'COMPUTED',
      pricingSource: 'MANUAL',
      meshAnalysisId: analysis.id,
      outputMeshAnalysisId: analysis.id,
    });
  });
});
