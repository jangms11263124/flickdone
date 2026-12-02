import { randomBytes, randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { eq } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import request, { type Response } from 'supertest';
import { App } from 'supertest/types';
import { CSRF_HEADER } from '../src/auth/csrf.guard';
import type { ErrorBody } from '../src/common/api-error';
import { DRIZZLE } from '../src/db/drizzle.module';
import * as s from '../src/db/schema';
import { importPolicy } from '../src/db/seed/import-policy';
import { NotificationSender } from '../src/notifications/notification-sender';
import {
  reviewResolutionResponseSchema,
  reviewTaskDetailResponseSchema,
  reviewTaskListResponseSchema,
} from '../src/review/review-task.schema';
import { ObjectStorage } from '../src/storage/object-storage';
import { FakeObjectStorage } from './support/fake-object-storage';
import { wallStatus } from './support/dfm-measurement-status.fixture';
import { createLocalTestDatabase } from './support/local-test-database';
import { AGREEMENTS, SIGNUP_PROFILE } from './support/order-auth.fixture';
import { createOrderFixture } from './support/order-creation.fixture';
import { samplePolicyFile } from './support/policy-file.sample';

/**
 * 견적 검토 큐 API (docs/api.md 6장). 견적 확정(검토 건을 만드는 쪽)이 아직 없어 DB에 직접 만든다.
 * 목록 테스트가 전체 건수를 보므로 첫 테스트로 둔다
 */
const hasDb = Boolean(process.env.DATABASE_URL);
const describeIfDb = hasDb ? describe : describe.skip;
const code = (res: Response) => (res.body as ErrorBody).error.code;
const details = (res: Response) => (res.body as ErrorBody).error.details;
type Reason = { code: string; itemNo?: number };

describeIfDb('견적 검토 큐 API (e2e)', () => {
  let context: Awaited<ReturnType<typeof createLocalTestDatabase>>;
  let app: INestApplication<App>;
  const roles = ['customer', 'operator', 'admin'] as const;
  const tokens = { customer: '', operator: '', admin: '' };
  const password = randomBytes(12).toString('base64url');
  const storage = new FakeObjectStorage();

  const http = () => request(app.getHttpServer());
  const url = (path: string) => `/api/v1/admin/review-tasks${path}`;
  const get = (path: string, token = tokens.operator) =>
    http().get(url(path)).set('Authorization', `Bearer ${token}`);
  const post = (path: string, body?: object, token = tokens.operator) => {
    const req = http().post(url(path)).set('Authorization', `Bearer ${token}`);
    return body ? req.send(body) : req;
  };
  const db = () => context.db;

  /** createOrderFixture의 QUOTED 견적(품목 1·3)을 IN_REVIEW + 열린 검토 건으로 바꾼다 */
  async function createTask(
    reasons: Reason[] = [
      { code: 'QUANTITY_LIMIT', itemNo: 1 },
      { code: 'HIGH_AMOUNT' },
    ],
  ) {
    const f = await createOrderFixture(db());
    await db()
      .update(s.quotes)
      .set({ status: 'IN_REVIEW', expiresAt: null })
      .where(eq(s.quotes.id, f.quote.id));
    await db()
      .update(s.quoteRevisionItems)
      .set({ finishCodes: ['BASIC', 'SUPPORT_REMOVAL'] })
      .where(eq(s.quoteRevisionItems.quoteRevisionId, f.revision.id));
    const taskId = `rvw_${randomUUID().slice(0, 8)}`;
    await db().insert(s.reviewTasks).values({
      id: randomUUID(),
      publicId: taskId,
      quoteId: f.quote.id,
      quoteRevisionId: f.revision.id,
      reasons,
    });
    return { ...f, taskId };
  }
  const taskRow = async (taskId: string) =>
    (
      await db()
        .select()
        .from(s.reviewTasks)
        .where(eq(s.reviewTasks.publicId, taskId))
    )[0];
  const quoteRow = async (id: string) =>
    (await db().select().from(s.quotes).where(eq(s.quotes.id, id)))[0];
  /** 검토 결과 이메일 알림 행 (Jira 131) */
  const notificationsOf = (quoteId: string) =>
    db()
      .select()
      .from(s.notifications)
      .where(eq(s.notifications.quoteId, quoteId));
  /**
   * 견적 화면 신호 (-155). 앱의 LISTEN 연결은 DATABASE_URL의 DB를 보므로 일회용 DB에서 직접 듣는다.
   * 이 문장 전에 커밋된 신호는 이 왕복이 끝나기 전에 도착한다
   */
  let quoteClient: PoolClient;
  const signals: string[] = [];
  const quoteSignals = async () => {
    await quoteClient.query('SELECT 1');
    return signals.splice(0);
  };
  /** 그 알림으로 보낼 메일 (보낼 때 DB에서 내용을 만든다) */
  const mailOf = async (quoteId: string) => {
    const [row] = await notificationsOf(quoteId);
    if (!row) throw new Error('검토 결과 알림이 없습니다');
    return app.get(NotificationSender).render(row);
  };

  beforeAll(async () => {
    context = await createLocalTestDatabase();
    await db().transaction((tx) => importPolicy(tx, samplePolicyFile));
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { AppModule } =
      require('../src/app.module.js') as typeof import('../src/app.module.js');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(DRIZZLE)
      .useValue(context.db)
      .overrideProvider(ObjectStorage)
      .useValue(storage)
      .compile();
    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();

    for (const role of roles) {
      const email = `${role}@review.e2e.test`;
      const res = await http()
        .post('/api/v1/auth/signup')
        .set(CSRF_HEADER, 'XMLHttpRequest')
        .send({ email, password, ...SIGNUP_PROFILE, agreements: AGREEMENTS })
        .expect(201);
      tokens[role] = (res.body as { accessToken: string }).accessToken;
      await db()
        .update(s.users)
        .set({ role: role.toUpperCase() as 'CUSTOMER' | 'OPERATOR' | 'ADMIN' })
        .where(eq(s.users.email, email));
    }
  });

  beforeAll(async () => {
    quoteClient = await context.pool.connect();
    quoteClient.on('notification', (message) => {
      if (message.channel === 'quote_events')
        signals.push(message.payload ?? '');
    });
    await quoteClient.query('LISTEN quote_events');
  });

  afterAll(async () => {
    quoteClient?.release();
    await app?.close();
    await context?.dispose();
  });

  it('목록: 기본은 열린 건만 먼저 들어온 순, status·reason 필터와 페이지', async () => {
    const a = await createTask([
      { code: 'QUANTITY_LIMIT', itemNo: 3 },
      { code: 'QUANTITY_LIMIT', itemNo: 1 },
      { code: 'HIGH_AMOUNT' },
    ]);
    const b = await createTask([{ code: 'KEYWORD' }]);
    const c = await createTask();
    await db()
      .update(s.reviewTasks)
      .set({ status: 'APPROVED' })
      .where(eq(s.reviewTasks.publicId, c.taskId));
    const list = async (query: string) =>
      reviewTaskListResponseSchema.parse((await get(query).expect(200)).body);

    const open = await list('');
    expect(open.items.map((i) => i.taskId)).toEqual([a.taskId, b.taskId]);
    expect(open).toMatchObject({ page: 1, size: 20, total: 2 });
    expect(open.items[0]).toMatchObject({
      quoteNo: a.quote.quoteNo,
      status: 'OPEN',
      reasonCodes: ['QUANTITY_LIMIT', 'HIGH_AMOUNT'],
      reviewItemNos: [1, 3],
      total: 27000,
    });
    expect((await list('?reason=KEYWORD')).items.map((i) => i.taskId)).toEqual([
      b.taskId,
    ]);
    expect((await list('?status=APPROVED')).items.map((i) => i.taskId)).toEqual(
      [c.taskId],
    );
    const page2 = await list('?size=1&page=2');
    expect(page2.items.map((i) => i.taskId)).toEqual([b.taskId]);
    expect(page2.total).toBe(2);
    expect(code(await get('?status=DONE').expect(400))).toBe(
      'VALIDATION_FAILED',
    );
  });

  it('권한: 로그인 안 하면 401, 고객은 403', async () => {
    const { taskId } = await createTask();
    await http().get(url('')).expect(401);
    expect(code(await get('', tokens.customer).expect(403))).toBe('FORBIDDEN');
    await post(`/${taskId}/approve`, undefined, tokens.customer).expect(403);
    expect((await quoteRow((await taskRow(taskId))!.quoteId))?.status).toBe(
      'IN_REVIEW',
    );
  });

  it('첨부 사양서의 공개 정보와 운영자·관리자 원본 다운로드를 제공한다', async () => {
    const t = await createTask();
    const readDetail = async (token = tokens.operator) =>
      reviewTaskDetailResponseSchema.parse(
        (await get(`/${t.taskId}`, token).expect(200)).body,
      );
    expect((await readDetail()).quote.specFile).toBeNull();
    const id = randomUUID();
    const fileId = `fil_${id.slice(0, 8)}`;
    const storageKey = `test-files/${id}`;
    await db()
      .insert(s.uploadedFiles)
      .values({
        id,
        publicId: fileId,
        ownerId: t.user.id,
        kind: 'SPEC_DOC',
        format: 'PDF',
        originalName: 'drawing.pdf',
        uploadKey: `test-upload/${id}`,
        storageKey,
        unit: 'MM',
        status: 'UPLOADED',
      });
    await db()
      .update(s.quotes)
      .set({ specFileId: id })
      .where(eq(s.quotes.id, t.quote.id));

    const download = (token: string) =>
      http()
        .get(`/api/v1/files/${fileId}/download-url`)
        .set('Authorization', `Bearer ${token}`);
    const [model] = t.files;
    for (const role of ['operator', 'admin'] as const) {
      const detail = await readDetail(tokens[role]);
      expect(detail.quote.specFile).toEqual({
        fileId,
        name: 'drawing.pdf',
        format: 'PDF',
        deleted: false,
      });
      const result = await download(tokens[role]).expect(200);
      expect(result.body).toMatchObject({ source: 'ORIGINAL' });
      expect(storage.calls.at(-1)).toEqual({
        op: 'presignGet',
        key: storageKey,
        options: {
          contentType: 'application/pdf',
          fileName: 'drawing.pdf',
          // 원본 내려받기는 1시간 (5차 QA 24번)
          expiresInSeconds: 3600,
        },
      });
      expect(detail.items[0]?.file.fileId).toBe(model!.publicId);
      await http()
        .get(`/api/v1/files/${model!.publicId}/download-url?purpose=PREVIEW`)
        .set('Authorization', `Bearer ${tokens[role]}`)
        .expect(200);
    }
    await get(`/${t.taskId}`, tokens.customer).expect(403);
    await download(tokens.customer).expect(404);

    await db()
      .update(s.uploadedFiles)
      .set({ deletedAt: new Date() })
      .where(eq(s.uploadedFiles.id, id));
    expect((await readDetail()).quote.specFile?.deleted).toBe(true);
    await download(tokens.operator).expect(410);
  });

  const MESH_ERRORS = {
    boundaryEdgeCount: 8,
    holeCount: 2,
    nonManifoldEdgeCount: 1,
    nonManifoldVertexCount: 0,
    selfIntersection: 'FOUND',
    selfIntersectionPointMm: [1, 2, 3],
  };

  async function insertMeshAnalysis(
    measurementStatus: unknown,
    meshErrors: Record<string, unknown> | null = null,
  ) {
    const id = randomUUID();
    await db()
      .insert(s.meshAnalyses)
      .values({
        id,
        analysisKey: randomUUID(),
        analyzerVersion: 'review-test',
        settingsHash: 'review-settings',
        unit: 'MM',
        measuredTarget: 'ORIGINAL',
        repairStatus: 'NOT_NEEDED',
        measurementStatus: measurementStatus as Record<string, unknown>,
        meshErrors,
      });
    return id;
  }

  it('상세: 사유·품목별 가격·원가·DFM·RAG 근거·AI 호출, 없는 건 404', async () => {
    const t = await createTask();
    const [first] = t.revisionItems;
    await db()
      .update(s.quoteRevisionItems)
      .set({
        materialCostKrw: 5318,
        machineCostKrw: 819,
        finishCostKrw: 3691,
        costKrw: 9828,
        marginRate: '0.3500',
        marginKrw: 3440,
        ragTimeFactor: '1.2048',
        ragMaterialFactor: '1.2836',
        meshAnalysisId: await insertMeshAnalysis(
          wallStatus('PROBED', 0.072),
          MESH_ERRORS,
        ),
      })
      .where(eq(s.quoteRevisionItems.id, first!.id));
    await db().insert(s.dfmResults).values({
      id: randomUUID(),
      quoteRevisionItemId: first!.id,
      ruleCode: 'OVERHANG',
      verdict: 'WARN',
      measuredValue: '0.4110',
      threshold: '0.3000',
      explanation: '오버행이 많아요',
    });
    const [history] = await db()
      .insert(s.printHistory)
      .values({
        id: randomUUID(),
        historyNo: 'PH-0349',
        printedDate: new Date('2026-09-01'),
        materialCode: 'STD_GREY',
        layerHeightMm: '0.10',
        quantity: 1,
        predictedPrintSeconds: 1362,
        actualPrintSeconds: 1566,
        predictedMaterialMm3: '11840.000',
        actualMaterialMm3: '15367.000',
        defect: true,
      })
      .returning();
    await db().insert(s.ragMatches).values({
      id: randomUUID(),
      quoteRevisionItemId: first!.id,
      printHistoryId: history!.id,
      rank: 1,
      similarity: '1.0000',
      timeRatio: '1.1498',
      materialRatio: '1.2979',
      excluded: true,
    });
    await db()
      .insert(s.aiCallLogs)
      .values({
        id: randomUUID(),
        kind: 'INTERPRET',
        quoteId: t.quote.id,
        round: 1,
        attemptNo: 1,
        model: 'qwen',
        schemaValid: true,
        result: { materialCode: 'STD_GREY' },
      });

    const body = reviewTaskDetailResponseSchema.parse(
      (await get(`/${t.taskId}`).expect(200)).body,
    );
    expect(body).toMatchObject({
      taskId: t.taskId,
      status: 'OPEN',
      reasons: [{ code: 'QUANTITY_LIMIT', itemNo: 1 }, { code: 'HIGH_AMOUNT' }],
      quote: {
        quoteNo: t.quote.quoteNo,
        status: 'IN_REVIEW',
        customer: { userId: t.user.publicId, email: t.user.email },
      },
      revision: { revisionNo: 1, createdByType: 'CUSTOMER' },
      summary: { total: 27000, vat: 2700, totalWithVat: 29700 },
      aiCalls: [
        { kind: 'INTERPRET', round: 1, result: { materialCode: 'STD_GREY' } },
      ],
    });
    expect(body.items.map((i) => i.itemNo)).toEqual([1, 3]);
    expect(body.items[0]).toMatchObject({
      file: {
        fileId: t.files[0]!.publicId,
        status: 'UPLOADED',
        deleted: false,
      },
      options: { materialCode: 'STD_GREY', layerHeightMm: 0.1 },
      price: {
        unitPrice: 1000,
        lineTotal: 12000,
        materialCost: 5318,
        cost: 9828,
        marginRate: 0.35,
        margin: 3440,
        ragTimeFactor: 1.2048,
        ragMaterialFactor: 1.2836,
      },
      dfm: {
        checks: [
          {
            ruleCode: 'OVERHANG',
            verdict: 'WARN',
            measured: 0.411,
            threshold: 0.3,
          },
        ],
      },
      ragMatches: [{ historyNo: 'PH-0349', timeRatio: 1.1498, excluded: true }],
      // 계산에 쓴 분석 결과의 벽 두께 제외 관측 (판정에 쓰지 않는 표시용, S15P31D110-427)
      wallExcludedObservation: {
        minimumMm: 0.072,
        pointMm: [0, 0, 1],
        hitPointMm: [0, 0, 0.8],
      },
      // 계산에 쓴 분석 결과의 메시 오류 개수 (판정에 쓰지 않는 표시용, S15P31D110-435)
      meshErrors: MESH_ERRORS,
    });
    expect(body.items[1]).toMatchObject({
      dfm: { checks: [] },
      ragMatches: [],
      wallExcludedObservation: null,
      meshErrors: null,
    });
    // 수량 · 금액 사유는 근거 한 줄을 채우지 않는다(형상 사유만, S15P31D110-435)
    expect(body.reasons.every((r) => r.detail === undefined)).toBe(true);
    expect(code(await get('/rvw_nothing').expect(404))).toBe('NOT_FOUND');
  });

  it('상세: 평가 당시 희망 납기, 품목 파일의 분석 오류, 비회원 견적은 고객 정보 null', async () => {
    const t = await createTask();
    await db()
      .update(s.quoteRevisions)
      .set({ requestedDueDate: new Date('2026-10-30') })
      .where(eq(s.quoteRevisions.id, t.revision.id));
    const [job] = await db()
      .insert(s.analysisJobs)
      .values({
        id: randomUUID(),
        fileId: t.files[1]!.id,
        trigger: 'UPLOAD',
        analyzerVersion: 'test',
        status: 'FAILED',
        failureReason: 'WORKER_ERROR',
        lastError: 'trimesh timeout',
        queueDeadlineAt: new Date(),
        jobDeadlineAt: new Date(),
      })
      .returning();
    await db()
      .update(s.uploadedFiles)
      .set({ currentAnalysisJobId: job!.id })
      .where(eq(s.uploadedFiles.id, t.files[1]!.id));
    const [guest] = await db()
      .insert(s.guestSessions)
      .values({
        id: randomUUID(),
        tokenHash: randomBytes(32).toString('hex'),
        expiresAt: new Date(Date.now() + 86400000),
      })
      .returning();
    await db()
      .update(s.quotes)
      .set({ customerId: null, guestSessionId: guest!.id })
      .where(eq(s.quotes.id, t.quote.id));

    const body = reviewTaskDetailResponseSchema.parse(
      (await get(`/${t.taskId}`).expect(200)).body,
    );
    expect(body.revision.requestedDueDate).toBe('2026-10-30');
    expect(body.quote.customer).toBeNull();
    expect(body.items.map((i) => i.analysis)).toEqual([
      null,
      {
        status: 'FAILED',
        failureReason: 'WORKER_ERROR',
        error: 'trimesh timeout',
      },
    ]);
  });

  it('승인: 검토 건 APPROVED, 견적 QUOTED, 유효기간 = 처리 시각 + 14일, 다시 처리하면 409', async () => {
    const t = await createTask();
    await quoteSignals();
    const res = reviewResolutionResponseSchema.parse(
      (await post(`/${t.taskId}/approve`, { note: '확인함' }).expect(200)).body,
    );
    expect(res).toMatchObject({
      taskId: t.taskId,
      status: 'APPROVED',
      quote: { quoteNo: t.quote.quoteNo, status: 'QUOTED' },
    });
    const task = await taskRow(t.taskId);
    const quote = await quoteRow(t.quote.id);
    expect(task).toMatchObject({
      status: 'APPROVED',
      resolutionNote: '확인함',
    });
    expect(task?.resolvedBy).not.toBeNull();
    expect(quote?.expiresAt?.toISOString()).toBe(res.quote.expiresAt);
    expect(quote!.expiresAt!.getTime() - task!.resolvedAt!.getTime()).toBe(
      14 * 24 * 3600 * 1000,
    );
    expect(code(await post(`/${t.taskId}/approve`).expect(409))).toBe(
      'REVIEW_ALREADY_RESOLVED',
    );
    expect(
      code(await post(`/${t.taskId}/reject`, { reason: '늦음' }).expect(409)),
    ).toBe('REVIEW_ALREADY_RESOLVED');

    // 화면 신호도 처리된 한 번만 (409는 롤백)
    expect(await quoteSignals()).toEqual([t.quote.quoteNo]);
    const notes = await notificationsOf(t.quote.id);
    expect(notes).toHaveLength(1); // 409로 끝난 처리는 알림을 더 만들지 않음
    expect(notes[0]).toMatchObject({
      userId: t.user.id,
      template: 'QUOTE_APPROVED',
      recipientEmail: t.user.email,
      dedupeKey: `QUOTE_REVIEWED:${t.quote.id}:1`,
      status: 'PENDING',
    });
    const mail = await mailOf(t.quote.id);
    expect(mail?.subject).toBe(
      `[flickdone] 견적 검토가 끝났습니다 (${t.quote.quoteNo})`,
    );
    expect(mail?.text).toContain('청구 금액: 29,700원');
    expect(mail?.text).toContain('주문 기한:');
    expect(mail?.text).not.toContain('확인함'); // 운영자 메모는 고객에게 보내지 않음
  });

  it('승인 불가: 파일 깨짐 422, 원본 삭제 410(깨짐과 겹쳐도 410), 가격 없음 409, 비활성 재질·후공정 400 → 견적·검토 건은 그대로, 반려는 됨', async () => {
    const invalid = await createTask();
    await db()
      .update(s.uploadedFiles)
      .set({ status: 'INVALID' })
      .where(eq(s.uploadedFiles.id, invalid.files[1]!.id));
    const deleted = await createTask();
    await db()
      .update(s.uploadedFiles)
      .set({ deletedAt: new Date() })
      .where(eq(s.uploadedFiles.id, deleted.files[0]!.id));
    const invalidDeleted = await createTask();
    await db()
      .update(s.uploadedFiles)
      .set({ status: 'INVALID', deletedAt: new Date() })
      .where(eq(s.uploadedFiles.id, invalidDeleted.files[0]!.id));
    const unpriced = await createTask();
    await db()
      .update(s.quoteRevisionItems)
      .set({
        calcStatus: 'NOT_COMPUTED',
        unitPriceKrw: null,
        lineTotalKrw: null,
      })
      .where(eq(s.quoteRevisionItems.id, unpriced.revisionItems[1]!.id));
    const inactive = await createTask();
    await db()
      .update(s.quoteRevisionItems)
      .set({ finishCodes: ['BASIC', 'GILDING'] })
      .where(eq(s.quoteRevisionItems.id, inactive.revisionItems[0]!.id));

    const cases = [
      [invalid, 422, 'FILE_INVALID', { itemNo: 3 }],
      [deleted, 410, 'FILE_DELETED', { itemNo: 1 }],
      [invalidDeleted, 410, 'FILE_DELETED', { itemNo: 1 }],
      [unpriced, 409, 'QUOTE_PRICE_REQUIRED', { itemNos: [3] }],
      [inactive, 400, 'VALIDATION_FAILED', { itemNos: [1] }],
    ] as const;
    await quoteSignals();
    for (const [t, status, errorCode, detail] of cases) {
      const res = await post(`/${t.taskId}/approve`).expect(status);
      expect(code(res)).toBe(errorCode);
      expect(details(res)).toEqual(detail);
      expect((await taskRow(t.taskId))?.status).toBe('OPEN');
      expect((await quoteRow(t.quote.id))?.status).toBe('IN_REVIEW');
    }
    for (const [t] of cases)
      expect(await notificationsOf(t.quote.id)).toEqual([]);
    expect(await quoteSignals()).toEqual([]); // 실패한 승인은 화면 신호도 없음
    await post(`/${invalid.taskId}/reject`, { reason: '파일 손상' }).expect(
      200,
    );
    expect(await quoteSignals()).toEqual([invalid.quote.quoteNo]);
    expect(
      (await notificationsOf(invalid.quote.id)).map((n) => n.template),
    ).toEqual(['QUOTE_REJECTED']);
  });

  it('금지어 사유가 있으면 승인 409(다른 사유와 섞여도), 반려만 된다. 주의어만 있으면 승인된다 (결정 A2)', async () => {
    const prohibited = await createTask([
      { code: 'KEYWORD' },
      { code: 'PROHIBITED_KEYWORD' },
      { code: 'HIGH_AMOUNT' },
    ]);
    const caution = await createTask([{ code: 'KEYWORD' }]);
    await quoteSignals();
    const res = await post(`/${prohibited.taskId}/approve`).expect(409);
    expect(code(res)).toBe('PROHIBITED_KEYWORD_REJECT_ONLY');
    expect((await taskRow(prohibited.taskId))?.status).toBe('OPEN');
    expect((await quoteRow(prohibited.quote.id))?.status).toBe('IN_REVIEW');
    expect(await notificationsOf(prohibited.quote.id)).toEqual([]);
    expect(await quoteSignals()).toEqual([]);

    await post(`/${caution.taskId}/approve`).expect(200);
    await post(`/${prohibited.taskId}/reject`, { reason: '금지 품목' }).expect(
      200,
    );
    // 처리된 건은 금지어보다 처리됨이 먼저
    expect(code(await post(`/${prohibited.taskId}/approve`).expect(409))).toBe(
      'REVIEW_ALREADY_RESOLVED',
    );
  });

  it('반려: 사유 필수, 검토 건·견적 REJECTED', async () => {
    const t = await createTask();
    for (const body of [{}, { reason: '   ' }, { reason: 'x', extra: 1 }]) {
      expect(code(await post(`/${t.taskId}/reject`, body).expect(400))).toBe(
        'VALIDATION_FAILED',
      );
    }
    const res = reviewResolutionResponseSchema.parse(
      (
        await post(`/${t.taskId}/reject`, {
          reason: '금지 품목',
          note: '총기 부품',
        }).expect(200)
      ).body,
    );
    expect(res).toMatchObject({
      status: 'REJECTED',
      quote: { status: 'REJECTED', expiresAt: null },
    });
    expect(await taskRow(t.taskId)).toMatchObject({
      status: 'REJECTED',
      rejectionReason: '금지 품목',
      resolutionNote: '총기 부품',
    });
    expect((await notificationsOf(t.quote.id)).map((n) => n.template)).toEqual([
      'QUOTE_REJECTED',
    ]); // 400으로 끝난 요청은 알림을 만들지 않음
    const mail = await mailOf(t.quote.id);
    expect(mail?.subject).toBe(
      `[flickdone] 견적이 반려되었습니다 (${t.quote.quoteNo})`,
    );
    expect(mail?.text).toContain('사유: 금지 품목');
    expect(mail?.text).not.toContain('총기 부품'); // 운영자 메모는 보내지 않음
  });

  it('두 운영자가 동시에 승인·반려하면 한 명만 처리되고 나머지는 409', async () => {
    const t = await createTask();
    await quoteSignals();
    const results = await Promise.all([
      post(`/${t.taskId}/approve`),
      post(`/${t.taskId}/reject`, { reason: '동시 처리' }, tokens.admin),
    ]);
    expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
      200, 409,
    ]);
    const loser = results.find((r) => r.status === 409);
    expect(loser && code(loser)).toBe('REVIEW_ALREADY_RESOLVED');
    const task = await taskRow(t.taskId);
    const quote = await quoteRow(t.quote.id);
    expect(quote?.status).toBe(
      task?.status === 'APPROVED' ? 'QUOTED' : 'REJECTED',
    );
    expect((await notificationsOf(t.quote.id)).map((n) => n.template)).toEqual([
      task?.status === 'APPROVED' ? 'QUOTE_APPROVED' : 'QUOTE_REJECTED',
    ]);
    expect(await quoteSignals()).toEqual([t.quote.quoteNo]);
  });
});
