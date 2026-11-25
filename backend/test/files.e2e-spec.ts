import { randomBytes, randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import request, { type Test } from 'supertest';
import { sha256Hex } from '../src/auth/auth-crypto';
import { CSRF_HEADER } from '../src/auth/csrf.guard';
import { GUEST_COOKIE } from '../src/auth/guest-session';
import type { ErrorBody } from '../src/common/api-error';
import { uuidv7 } from '../src/common/uuid';
import * as s from '../src/db/schema';
import {
  ANALYSIS_SETTINGS,
  ANALYZER_VERSION,
  SETTINGS_HASH,
} from '../src/files/analysis-request';
import {
  analysisResponseSchema,
  downloadUrlResponseSchema,
  fileResponseSchema,
  uploadUrlResponseSchema,
} from '../src/files/files.schema';
import { UploadCleanup } from '../src/files/upload-cleanup';
import {
  ObjectStorage,
  StorageUnavailableError,
} from '../src/storage/object-storage';
import { FakeObjectStorage } from './support/fake-object-storage';
import {
  createOrderAuthHarness,
  registerAndLogin,
  type OrderAuthHarness,
} from './support/order-auth.fixture';

/**
 * docs/api.md 3장 업로드 URL·complete·파일 조회 (-154 1단계 동작표).
 * 저장소는 메모리 가짜로 바꿔 장애·이상 응답을 일부러 만든다. 실제 서명 검증은 object-storage e2e가 본다
 */
const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;
const MB = 1024 * 1024;

type Actor = { authorization: string } | { cookie: string };

function code(res: { body: unknown }) {
  return (res.body as ErrorBody).error;
}

describeIfDb('파일 업로드 API (e2e)', () => {
  const storage = new FakeObjectStorage();
  let harness: OrderAuthHarness;
  let customer: Actor;

  beforeAll(async () => {
    harness = await createOrderAuthHarness((builder) =>
      builder.overrideProvider(ObjectStorage).useValue(storage),
    );
    customer = await registerAndLogin(harness);
  }, 60_000);
  afterAll(() => harness?.close());
  beforeEach(async () => {
    storage.reset();
    // 앞 테스트의 호출 수가 뒤 테스트의 호출 제한에 걸리지 않게
    await harness.db.execute(sql`DELETE FROM rate_limit_counters`);
  });

  const http = () => request(harness.app.getHttpServer());

  function as(pending: Test, actor: Actor): Test {
    return 'authorization' in actor
      ? pending.set('Authorization', actor.authorization)
      : pending.set('Cookie', actor.cookie).set(CSRF_HEADER, 'XMLHttpRequest');
  }

  /** 비회원 세션. 세션 시작 API가 아직 없어 행을 직접 만든다 */
  async function guest(
    overrides: Partial<typeof s.guestSessions.$inferInsert> = {},
  ) {
    const token = randomBytes(32).toString('base64url');
    const [session] = await harness.db
      .insert(s.guestSessions)
      .values({
        id: uuidv7(),
        tokenHash: sha256Hex(token),
        expiresAt: new Date(Date.now() + 86_400_000),
        ...overrides,
      })
      .returning();
    return { id: session!.id, cookie: `${GUEST_COOKIE}=${token}` };
  }

  const uploadUrl = (actor: Actor, body: Record<string, unknown> = {}) =>
    as(http().post('/api/v1/files/upload-url'), actor).send({
      fileName: 'bracket.stl',
      sizeBytes: 1234,
      kind: 'MODEL',
      unit: 'MM',
      ...body,
    });
  const complete = (actor: Actor, fileId: string) =>
    as(http().post(`/api/v1/files/${fileId}/complete`), actor).send();
  const getFile = (actor: Actor, fileId: string) =>
    as(http().get(`/api/v1/files/${fileId}`), actor);

  async function row(fileId: string) {
    const [file] = await harness.db
      .select()
      .from(s.uploadedFiles)
      .where(eq(s.uploadedFiles.publicId, fileId));
    return file!;
  }

  /** upload-url를 받고 브라우저 PUT을 흉내 낸다 (put으로 실제 올라간 크기·형식을 바꿀 수 있음) */
  async function uploaded(
    actor: Actor,
    body: Record<string, unknown> = {},
    put: { sizeBytes?: number; contentType?: string } = {},
  ) {
    const res = await uploadUrl(actor, body).expect(201);
    const { fileId, contentType } = uploadUrlResponseSchema.parse(res.body);
    const file = await row(fileId);
    storage.put(
      file.uploadKey,
      put.sizeBytes ?? (body.sizeBytes as number | undefined) ?? 1234,
      put.contentType ?? contentType,
    );
    return { fileId, uploadKey: file.uploadKey };
  }

  async function jobsOf(fileId: string) {
    const file = await row(fileId);
    return harness.db
      .select()
      .from(s.analysisJobs)
      .where(eq(s.analysisJobs.fileId, file.id))
      .orderBy(s.analysisJobs.queuedAt);
  }

  const analysisOf = (actor: Actor, fileId: string) =>
    as(http().get(`/api/v1/files/${fileId}/analysis`), actor);
  const reanalyze = (actor: Actor, fileId: string) =>
    as(http().post(`/api/v1/files/${fileId}/reanalyze`), actor).send();
  const adminReanalyze = (actor: Actor, fileId: string) =>
    as(http().post(`/api/v1/admin/files/${fileId}/reanalyze`), actor).send();
  const downloadUrl = (actor: Actor, fileId: string, query = '') =>
    as(http().get(`/api/v1/files/${fileId}/download-url${query}`), actor);

  /** 업로드부터 complete까지 마친 파일 */
  async function completed(actor: Actor, body: Record<string, unknown> = {}) {
    const { fileId } = await uploaded(actor, body);
    await complete(actor, fileId).expect(200);
    return fileId;
  }

  /** 워커 결과 흉내: 현재 작업을 실패로 끝내거나, 결과 행을 만들어 성공으로 끝낸다 */
  async function finishJob(
    fileId: string,
    outcome:
      | { failureReason: 'WORKER_ERROR' | 'QUEUE_TIMEOUT' | 'PARSE_ERROR' }
      | { mesh: Partial<typeof s.meshAnalyses.$inferInsert> },
  ) {
    const file = await row(fileId);
    const jobId = file.currentAnalysisJobId;
    if (!jobId) throw new Error('분석 작업 없음');
    const finished = { finishedAt: sql`clock_timestamp()` };
    if ('failureReason' in outcome) {
      await harness.db
        .update(s.analysisJobs)
        .set({
          status: 'FAILED',
          failureReason: outcome.failureReason,
          ...finished,
        })
        .where(eq(s.analysisJobs.id, jobId));
      return;
    }
    const [mesh] = await harness.db
      .insert(s.meshAnalyses)
      .values({
        id: uuidv7(),
        analysisKey: randomUUID(),
        analyzerVersion: ANALYZER_VERSION,
        settingsHash: SETTINGS_HASH,
        unit: file.unit,
        measuredTarget: 'ORIGINAL',
        repairStatus: 'NOT_NEEDED',
        bboxXMm: '40',
        bboxYMm: '20',
        bboxZMm: '30',
        volumeMm3: '9062',
        surfaceAreaMm2: '5400',
        overhangRatio: '0.412',
        isWatertight: true,
        isManifold: true,
        hasSelfIntersection: false,
        ...outcome.mesh,
      })
      .returning();
    await harness.db
      .update(s.analysisJobs)
      .set({ status: 'SUCCEEDED', meshAnalysisId: mesh!.id, ...finished })
      .where(eq(s.analysisJobs.id, jobId));
  }

  const analysisBody = (res: { body: unknown }) =>
    analysisResponseSchema.parse(res.body);

  describe('요청 주체·권한', () => {
    it('Authorization이 있으면 회원으로만 본다: 틀린 토큰은 쿠키가 있어도 401', async () => {
      const session = await guest();
      const res = await http()
        .post('/api/v1/files/upload-url')
        .set('Authorization', 'Bearer wrong')
        .set('Cookie', session.cookie)
        .set(CSRF_HEADER, 'XMLHttpRequest')
        .send({
          fileName: 'a.stl',
          sizeBytes: 1,
          kind: 'MODEL',
          unit: 'MM',
        })
        .expect(401);
      expect(code(res).code).toBe('UNAUTHORIZED');
    });

    it('운영자·관리자는 업로드할 수 없다 (403)', async () => {
      const operator = await registerAndLogin(harness, 'OPERATOR');
      const res = await uploadUrl(operator).expect(403);
      expect(code(res).code).toBe('FORBIDDEN');
    });

    it('비회원: 세션 쿠키 + X-Requested-With면 받는다. 헤더가 없으면 403', async () => {
      const session = await guest();
      const { fileId } = uploadUrlResponseSchema.parse(
        (await uploadUrl(session).expect(201)).body,
      );
      expect((await row(fileId)).guestSessionId).toBe(session.id);
      const refused = await http()
        .post('/api/v1/files/upload-url')
        .set('Cookie', session.cookie)
        .send({ fileName: 'a.stl', sizeBytes: 1, kind: 'MODEL', unit: 'MM' })
        .expect(403);
      expect(code(refused).code).toBe('FORBIDDEN');
    });

    it('비회원 활동 시각은 1분에 한 번만 갱신하고, 갱신할 때만 쿠키를 다시 내린다 (ERD 5장)', async () => {
      const session = await guest({
        lastSeenAt: new Date(Date.now() - 2 * 60_000),
        expiresAt: new Date(Date.now() + 60_000),
      });
      const first = await uploadUrl(session).expect(201);
      expect(String(first.headers['set-cookie'])).toContain(`${GUEST_COOKIE}=`);
      const [touched] = await harness.db
        .select()
        .from(s.guestSessions)
        .where(eq(s.guestSessions.id, session.id));
      // 서버 만료 = 마지막 활동 + 30일
      expect(touched!.expiresAt.getTime() - touched!.lastSeenAt.getTime()).toBe(
        30 * 86_400_000,
      );
      const second = await uploadUrl(session).expect(201);
      expect(second.headers['set-cookie']).toBeUndefined();
      const [again] = await harness.db
        .select()
        .from(s.guestSessions)
        .where(eq(s.guestSessions.id, session.id));
      expect(again!.lastSeenAt).toEqual(touched!.lastSeenAt);
    });

    it('로그인도 유효한 세션도 없으면 401 GUEST_SESSION_REQUIRED (없음·만료·닫힘)', async () => {
      const noCookie = await http()
        .post('/api/v1/files/upload-url')
        .set(CSRF_HEADER, 'XMLHttpRequest')
        .send({})
        .expect(401);
      expect(code(noCookie).code).toBe('GUEST_SESSION_REQUIRED');
      for (const session of [
        await guest({ expiresAt: new Date(Date.now() - 1000) }),
        await guest({ closedAt: new Date() }),
      ]) {
        const res = await uploadUrl(session).expect(401);
        expect(code(res).code).toBe('GUEST_SESSION_REQUIRED');
      }
    });

    it('남의 파일은 404: 다른 회원, 다른 세션, 회원이 비회원 파일', async () => {
      const session = await guest();
      const mine = await uploaded(customer);
      const guestFile = await uploaded(session);
      const other = await registerAndLogin(harness);
      await getFile(other, mine.fileId).expect(404);
      await complete(other, mine.fileId).expect(404);
      await getFile(await guest(), guestFile.fileId).expect(404);
      await getFile(customer, guestFile.fileId).expect(404);
      expect((await row(mine.fileId)).status).toBe('UPLOADING');
    });

    it('운영자·관리자는 모든 파일을 조회한다', async () => {
      const { fileId } = await uploaded(customer);
      const admin = await registerAndLogin(harness, 'ADMIN');
      const res = await getFile(admin, fileId).expect(200);
      expect(fileResponseSchema.parse(res.body).fileId).toBe(fileId);
    });
  });

  describe('POST /files/upload-url', () => {
    it('업로드 중 파일 행 + 형식·크기를 고정한 5분짜리 서명 URL', async () => {
      const before = Date.now();
      const res = await uploadUrl(customer, {
        fileName: '  브래킷 v2.STL ',
        unit: 'INCH',
      }).expect(201);
      const body = uploadUrlResponseSchema.parse(res.body);
      expect(body.fileId).toMatch(/^fil_[0-9A-Za-z]{10}$/);
      expect(body.contentType).toBe('model/stl');
      const expiresAt = Date.parse(body.expiresAt);
      expect(expiresAt).toBeGreaterThanOrEqual(before + 299_000);
      expect(expiresAt).toBeLessThanOrEqual(Date.now() + 300_000);
      const file = await row(body.fileId);
      expect(file).toMatchObject({
        kind: 'MODEL',
        format: 'STL',
        originalName: '브래킷 v2.STL',
        unit: 'INCH',
        status: 'UPLOADING',
        storageKey: null,
        deletedAt: null,
      });
      expect(file.uploadKey).toMatch(/^uploads\/[0-9a-f]{32}\.stl$/);
      expect(body.uploadUrl).toContain(file.uploadKey);
      // 내부 UUID·저장소 키는 응답에 없다
      expect(JSON.stringify(res.body)).not.toContain(file.id);
    });

    it('확장자와 종류가 맞아야 한다 (.jpeg는 JPG, 대소문자 무시)', async () => {
      for (const body of [
        { fileName: 'a.exe' },
        { fileName: 'a.pdf' },
        { fileName: 'stl' },
        { fileName: 'a.stl', kind: 'SPEC_DOC' },
      ]) {
        const res = await uploadUrl(customer, body).expect(400);
        expect(code(res).code).toBe('UNSUPPORTED_FILE_FORMAT');
      }
      const res = await uploadUrl(customer, {
        fileName: 'scan.JPEG',
        kind: 'SPEC_DOC',
      }).expect(201);
      const { fileId, contentType } = uploadUrlResponseSchema.parse(res.body);
      expect(contentType).toBe('image/jpeg');
      expect((await row(fileId)).format).toBe('JPG');
    });

    it('100MB까지 받고 넘으면 413', async () => {
      await uploadUrl(customer, { sizeBytes: 100 * MB }).expect(201);
      const res = await uploadUrl(customer, { sizeBytes: 100 * MB + 1 }).expect(
        413,
      );
      expect(code(res).code).toBe('FILE_TOO_LARGE');
    });

    it('형식이 틀린 본문은 400 VALIDATION_FAILED', async () => {
      for (const body of [
        { sizeBytes: 0 },
        { sizeBytes: 1.5 },
        { fileName: '   ' },
        { fileName: `${'a'.repeat(252)}.stl` },
        { fileName: 'a\nb.stl' },
        { unit: undefined },
        { unit: 'CM' },
      ]) {
        const res = await uploadUrl(customer, body).expect(400);
        expect(code(res).code).toBe('VALIDATION_FAILED');
      }
    });

    it('비회원 20개 상한: 동시에 30번 요청해도 20개만 발급, 삭제되면 자리가 풀린다', async () => {
      const session = await guest();
      const results = await Promise.all(
        Array.from({ length: 30 }, (_, i) =>
          uploadUrl(session, { fileName: `part-${i}.stl` }),
        ),
      );
      expect(results.filter((r) => r.status === 201)).toHaveLength(20);
      const refused = results.filter((r) => r.status === 429);
      expect(refused).toHaveLength(10);
      for (const res of refused)
        expect(code(res).details).toEqual({ reason: 'GUEST_FILE_LIMIT' });

      await harness.db
        .update(s.uploadedFiles)
        .set({ deletedAt: new Date() })
        .where(
          sql`${s.uploadedFiles.id} = (SELECT id FROM uploaded_files WHERE guest_session_id = ${session.id} LIMIT 1)`,
        );
      await uploadUrl(session).expect(201);
    });

    it('호출 한도를 넘으면 429 RATE_LIMIT', async () => {
      const user = await registerAndLogin(harness);
      const counter = `upload-url:USER:${user.user.id}`;
      await harness.db.execute(sql`
        INSERT INTO rate_limit_counters (counter_key, window_started_at, count)
        VALUES (${counter}, now(), 60)`);
      const res = await uploadUrl(user).expect(429);
      expect(code(res).details).toEqual({ reason: 'RATE_LIMIT' });
    });

    it('저장소를 쓸 수 없으면 503 + Retry-After이고 파일 행을 남기지 않는다', async () => {
      const user = await registerAndLogin(harness);
      storage.failures.presignPut = new StorageUnavailableError();
      const res = await uploadUrl(user).expect(503);
      expect(res.headers['retry-after']).toBe('5');
      const rows = await harness.db
        .select()
        .from(s.uploadedFiles)
        .where(eq(s.uploadedFiles.ownerId, user.user.id));
      expect(rows).toHaveLength(0);
    });
  });

  describe('POST /files/{fileId}/complete', () => {
    it('3D 파일: 불변 키로 복사·기록하고 분석 작업·발행 대기 행을 함께 만든다. 임시 객체는 지운다', async () => {
      const { fileId, uploadKey } = await uploaded(customer, {
        unit: 'INCH',
      });
      const res = await complete(customer, fileId).expect(200);
      const body = fileResponseSchema.parse(res.body);
      expect(body).toMatchObject({
        fileId,
        status: 'UPLOADED',
        sizeBytes: 1234,
        unit: 'INCH',
        rejectReason: null,
        deletedAt: null,
        analysis: { status: 'QUEUED', failureReason: null },
      });
      const file = await row(fileId);
      expect(file.storageKey).toMatch(/^files\/[0-9a-f]{32}\.stl$/);
      expect(storage.objects.has(file.storageKey ?? '')).toBe(true);
      expect(storage.objects.has(uploadKey)).toBe(false);

      const [job, ...more] = await jobsOf(fileId);
      expect(more).toHaveLength(0);
      expect(job).toMatchObject({
        trigger: 'UPLOAD',
        status: 'QUEUED',
        analyzerVersion: ANALYZER_VERSION,
        attempts: 0,
      });
      expect(file.currentAnalysisJobId).toBe(job!.id);
      expect(job!.queueDeadlineAt.getTime() - job!.queuedAt.getTime()).toBe(
        30 * 60_000,
      );
      expect(job!.jobDeadlineAt.getTime() - job!.queuedAt.getTime()).toBe(
        90 * 60_000,
      );
      const outbox = await harness.db
        .select()
        .from(s.outboxEvents)
        .where(eq(s.outboxEvents.aggregateId, job!.id));
      expect(outbox).toHaveLength(1);
      expect(outbox[0]).toMatchObject({
        eventType: 'ANALYSIS_REQUESTED',
        status: 'PENDING',
        payload: {
          jobId: job!.id,
          fileId: file.id,
          storageKey: file.storageKey,
          unit: 'INCH',
          analyzerVersion: ANALYZER_VERSION,
          settings: ANALYSIS_SETTINGS,
          settingsHash: SETTINGS_HASH,
        },
      });
    });

    it('사양서는 고정만 하고 분석 작업을 만들지 않는다', async () => {
      const { fileId } = await uploaded(customer, {
        fileName: 'spec.pdf',
        kind: 'SPEC_DOC',
      });
      const res = await complete(customer, fileId).expect(200);
      expect(fileResponseSchema.parse(res.body).analysis).toBeNull();
      expect(await jobsOf(fileId)).toHaveLength(0);
    });

    it('비회원도 세션 쿠키로 완료한다', async () => {
      const session = await guest();
      const { fileId } = await uploaded(session);
      const res = await complete(session, fileId).expect(200);
      expect(fileResponseSchema.parse(res.body).status).toBe('UPLOADED');
    });

    it('PUT이 끝나지 않았으면 409 UPLOAD_NOT_FOUND, 업로드 중으로 남아 다시 부를 수 있다', async () => {
      const res = await uploadUrl(customer).expect(201);
      const { fileId } = uploadUrlResponseSchema.parse(res.body);
      const refused = await complete(customer, fileId).expect(409);
      expect(code(refused).code).toBe('UPLOAD_NOT_FOUND');
      const file = await row(fileId);
      expect(file.status).toBe('UPLOADING');
      storage.put(file.uploadKey, 1234, 'model/stl');
      await complete(customer, fileId).expect(200);
    });

    it('실제 크기가 100MB를 넘으면 413: 거절·삭제 처리하고 복사하지 않는다. 다시 불러도 같은 413', async () => {
      const { fileId, uploadKey } = await uploaded(
        customer,
        {},
        { sizeBytes: 100 * MB + 1 },
      );
      const res = await complete(customer, fileId).expect(413);
      expect(code(res).code).toBe('FILE_TOO_LARGE');
      const file = await row(fileId);
      expect(file).toMatchObject({
        status: 'INVALID',
        rejectReason: 'FILE_TOO_LARGE',
        storageKey: null,
      });
      expect(file.deletedAt).not.toBeNull();
      expect(storage.calls.some((c) => c.op === 'copy')).toBe(false);
      expect(storage.objects.has(uploadKey)).toBe(false);
      await complete(customer, fileId).expect(413);
    });

    it('저장된 형식이 다르면 400 UNSUPPORTED_FILE_FORMAT, 다시 불러도 같은 400', async () => {
      const { fileId } = await uploaded(
        customer,
        {},
        { contentType: 'text/html' },
      );
      const res = await complete(customer, fileId).expect(400);
      expect(code(res).code).toBe('UNSUPPORTED_FILE_FORMAT');
      expect((await row(fileId)).rejectReason).toBe('UNSUPPORTED_FILE_FORMAT');
      await complete(customer, fileId).expect(400);
    });

    it('복사 직전에 원본이 사라지면 409 UPLOAD_NOT_FOUND', async () => {
      const { fileId } = await uploaded(customer);
      storage.vanishBeforeCopy = true;
      const res = await complete(customer, fileId).expect(409);
      expect(code(res).code).toBe('UPLOAD_NOT_FOUND');
      expect((await row(fileId)).status).toBe('UPLOADING');
    });

    it('복사본 크기가 다르면 저장소 문제로 보고 되돌린 뒤 503', async () => {
      const { fileId } = await uploaded(customer);
      storage.copySizeDelta = 1;
      const res = await complete(customer, fileId).expect(503);
      expect(res.headers['retry-after']).toBe('5');
      const file = await row(fileId);
      expect(file).toMatchObject({ status: 'UPLOADING', storageKey: null });
      expect(await jobsOf(fileId)).toHaveLength(0);
    });

    it('저장소 장애는 되돌림 + 503 + Retry-After, 고친 뒤 같은 요청을 다시 부르면 끝난다', async () => {
      const { fileId } = await uploaded(customer);
      storage.failures.head = new StorageUnavailableError();
      const res = await complete(customer, fileId).expect(503);
      expect(code(res).code).toBe('STORAGE_UNAVAILABLE');
      expect(res.headers['retry-after']).toBe('5');
      expect((await row(fileId)).status).toBe('UPLOADING');
      delete storage.failures.head;
      await complete(customer, fileId).expect(200);
      expect(await jobsOf(fileId)).toHaveLength(1);
    });

    it('다시 부르면 저장소를 건드리지 않고 같은 응답, 작업도 하나', async () => {
      const { fileId } = await uploaded(customer);
      const first = await complete(customer, fileId).expect(200);
      storage.calls.length = 0;
      const again = await complete(customer, fileId).expect(200);
      expect(again.body).toEqual(first.body);
      expect(storage.calls).toHaveLength(0);
      expect(await jobsOf(fileId)).toHaveLength(1);
    });

    it('동시에 두 번 불러도 한 요청만 복사하고 작업은 하나. 진 요청은 복사가 끝났으면 같은 응답, 아직이면 409', async () => {
      const { fileId } = await uploaded(customer);
      const [a, b] = await Promise.all([
        complete(customer, fileId),
        complete(customer, fileId),
      ]);
      const statuses = [a.status, b.status].toSorted((x, y) => x - y);
      expect([
        [200, 200],
        [200, 409],
      ]).toContainEqual(statuses);
      for (const res of [a, b]) {
        if (res.status === 200)
          expect(res.body).toMatchObject({ analysis: { status: 'QUEUED' } });
        else expect(code(res).code).toBe('FILE_NOT_READY');
      }
      expect(storage.calls.filter((c) => c.op === 'copy')).toHaveLength(1);
      expect(await jobsOf(fileId)).toHaveLength(1);
    });

    it('임시 객체 삭제가 실패해도 완료는 그대로 (1일 수명 규칙이 지움)', async () => {
      const { fileId } = await uploaded(customer);
      storage.failures.delete = new StorageUnavailableError();
      await complete(customer, fileId).expect(200);
      expect((await row(fileId)).status).toBe('UPLOADED');
    });
  });

  describe('GET /files/{fileId}', () => {
    it('업로드 중·완료 상태와 분석 상태를 보여 준다', async () => {
      const { fileId } = await uploaded(customer);
      const before = fileResponseSchema.parse(
        (await getFile(customer, fileId).expect(200)).body,
      );
      expect(before).toMatchObject({
        status: 'UPLOADING',
        sizeBytes: null,
        fileName: 'bracket.stl',
        analysis: null,
      });
      await complete(customer, fileId).expect(200);
      const after = fileResponseSchema.parse(
        (await getFile(customer, fileId).expect(200)).body,
      );
      expect(after).toMatchObject({
        status: 'UPLOADED',
        sizeBytes: 1234,
        analysis: { status: 'QUEUED' },
      });
    });

    it('거절된 파일도 오류 대신 상태(rejectReason·deletedAt)로 보여 준다', async () => {
      const { fileId } = await uploaded(
        customer,
        {},
        { sizeBytes: 100 * MB + 1 },
      );
      await complete(customer, fileId).expect(413);
      const body = fileResponseSchema.parse(
        (await getFile(customer, fileId).expect(200)).body,
      );
      expect(body.status).toBe('INVALID');
      expect(body.rejectReason).toBe('FILE_TOO_LARGE');
      expect(body.deletedAt).not.toBeNull();
    });
  });

  describe('1시간 미완료 정리', () => {
    it('1시간 지난 업로드 중·1시간 5분 지난 복사 중 끊긴 파일만 삭제 처리 → 비회원 자리가 풀리고 늦은 complete는 410', async () => {
      const session = await guest();
      const stale = await uploaded(session);
      const stuck = await uploaded(session); // complete가 선점한 뒤 복사 중에 죽은 파일 (1시간 5분 지남)
      const copying = await uploaded(session); // 1시간 직전에 선점해 아직 복사 중인 파일 → 아직 지우지 않는다
      const fresh = await uploaded(session);
      const done = await uploaded(session);
      await complete(session, done.fileId).expect(200);
      await harness.db
        .update(s.uploadedFiles)
        .set({ status: 'UPLOADED' })
        .where(
          sql`${s.uploadedFiles.publicId} IN (${stuck.fileId}, ${copying.fileId})`,
        );
      await harness.db
        .update(s.uploadedFiles)
        .set({ createdAt: sql`now() - interval '61 minutes'` })
        .where(
          sql`${s.uploadedFiles.publicId} IN (${stale.fileId}, ${copying.fileId}, ${done.fileId})`,
        );
      await harness.db
        .update(s.uploadedFiles)
        .set({ createdAt: sql`now() - interval '66 minutes'` })
        .where(eq(s.uploadedFiles.publicId, stuck.fileId));

      await harness.app.get(UploadCleanup).runOnce();

      expect((await row(stale.fileId)).deletedAt).not.toBeNull();
      expect((await row(stuck.fileId)).deletedAt).not.toBeNull();
      expect((await row(copying.fileId)).deletedAt).toBeNull();
      expect((await row(fresh.fileId)).deletedAt).toBeNull();
      expect((await row(done.fileId)).deletedAt).toBeNull();
      const late = await complete(session, stale.fileId).expect(410);
      expect(code(late).code).toBe('FILE_DELETED');
      const [held] = await harness.db
        .select({ n: sql<number>`count(*)::int` })
        .from(s.uploadedFiles)
        .where(
          sql`${s.uploadedFiles.guestSessionId} = ${session.id} AND ${s.uploadedFiles.deletedAt} IS NULL`,
        );
      expect(held?.n).toBe(3);
    });
  });

  describe('GET /files/{fileId}/analysis', () => {
    let staff: Actor;
    beforeAll(async () => {
      staff = await registerAndLogin(harness, 'OPERATOR');
    });

    it('본인·운영자는 보고 남의 것은 404, 사양서도 404, reused는 운영자 응답에만', async () => {
      const fileId = await completed(customer);
      const mine = analysisBody(await analysisOf(customer, fileId).expect(200));
      expect(mine).toMatchObject({ status: 'QUEUED', computable: false });
      expect(mine).not.toHaveProperty('reused');
      expect(
        analysisBody(await analysisOf(staff, fileId).expect(200)).reused,
      ).toBe(false);
      await analysisOf(await registerAndLogin(harness), fileId).expect(404);
      const spec = await completed(customer, {
        fileName: 'spec.pdf',
        kind: 'SPEC_DOC',
      });
      await analysisOf(customer, spec).expect(404);
    });

    it('업로드 완료 전이면 오류 대신 status null', async () => {
      const { fileId } = await uploaded(customer);
      const body = analysisBody(await analysisOf(customer, fileId).expect(200));
      expect(body).toMatchObject({ status: null, computable: false });
    });

    it('성공 결과를 mm 숫자로 주고, 수리에 실패한 새 결과보다 예전 계산 가능한 결과를 쓴다', async () => {
      const fileId = await completed(customer);
      await finishJob(fileId, { mesh: {} });
      expect(
        analysisBody(await analysisOf(customer, fileId).expect(200)),
      ).toMatchObject({
        status: 'SUCCEEDED',
        bboxMm: { x: 40, y: 20, z: 30 },
        volumeMm3: 9062,
        surfaceAreaMm2: 5400,
        overhangRatio: 0.412,
        computable: true,
        notice: null,
      });
      await adminReanalyze(staff, fileId).expect(202);
      await finishJob(fileId, {
        mesh: {
          repairStatus: 'FAILED',
          measuredTarget: 'REPAIRED',
          volumeMm3: null,
          bboxXMm: '41',
        },
      });
      expect(
        analysisBody(await analysisOf(customer, fileId).expect(200)),
      ).toMatchObject({
        status: 'SUCCEEDED',
        bboxMm: { x: 40 },
        computable: true,
        notice: null,
      });
    });

    it('수리 실패만 있으면 그 측정값을 computable false로 + REPAIR_FAILED', async () => {
      const fileId = await completed(customer);
      await finishJob(fileId, {
        mesh: { repairStatus: 'FAILED', volumeMm3: null },
      });
      expect(
        analysisBody(await analysisOf(customer, fileId).expect(200)),
      ).toMatchObject({
        repairStatus: 'FAILED',
        volumeMm3: null,
        bboxMm: { x: 40, y: 20, z: 30 },
        computable: false,
        notice: { code: 'REPAIR_FAILED' },
        canRetry: false,
      });
    });

    it('실패: 워커 오류는 ANALYSIS_FAILED + canRetry, 파싱 실패는 PARSE_ERROR', async () => {
      const failed = await completed(customer);
      await finishJob(failed, { failureReason: 'WORKER_ERROR' });
      expect(
        analysisBody(await analysisOf(customer, failed).expect(200)),
      ).toMatchObject({
        status: 'FAILED',
        failureReason: 'WORKER_ERROR',
        notice: { code: 'ANALYSIS_FAILED' },
        canRetry: true,
      });
      const broken = await completed(customer);
      await finishJob(broken, { failureReason: 'PARSE_ERROR' });
      expect(
        analysisBody(await analysisOf(customer, broken).expect(200)),
      ).toMatchObject({
        notice: { code: 'PARSE_ERROR' },
        canRetry: false,
      });
    });

    it('삭제된 파일도 오류 대신 상태로 답한다', async () => {
      const fileId = await completed(customer);
      await finishJob(fileId, { mesh: {} });
      await harness.db
        .update(s.uploadedFiles)
        .set({ deletedAt: new Date() })
        .where(eq(s.uploadedFiles.publicId, fileId));
      expect(
        analysisBody(await analysisOf(customer, fileId).expect(200)).computable,
      ).toBe(true);
    });
  });

  describe('POST /files/{fileId}/reanalyze (고객)', () => {
    it('워커 오류로 실패한 파일: 202 + 새 작업(CUSTOMER_RETRY)·발행 대기 행, 진행 중이면 409', async () => {
      const fileId = await completed(customer);
      await finishJob(fileId, { failureReason: 'WORKER_ERROR' });
      const res = await reanalyze(customer, fileId).expect(202);
      expect(analysisBody(res)).toMatchObject({
        status: 'QUEUED',
        canRetry: false,
      });
      const jobs = await jobsOf(fileId);
      expect(jobs.map((j) => j.trigger)).toEqual(['UPLOAD', 'CUSTOMER_RETRY']);
      const retry = jobs[1]!;
      expect((await row(fileId)).currentAnalysisJobId).toBe(retry.id);
      const outbox = await harness.db
        .select()
        .from(s.outboxEvents)
        .where(eq(s.outboxEvents.aggregateId, retry.id));
      expect(outbox).toHaveLength(1);
      const again = await reanalyze(customer, fileId).expect(409);
      expect(code(again).code).toBe('ANALYSIS_IN_PROGRESS');
    });

    it('파일당 하루 3번: 네 번째는 429 REANALYZE_LIMIT', async () => {
      const fileId = await completed(customer);
      for (let i = 0; i < 3; i++) {
        await finishJob(fileId, { failureReason: 'QUEUE_TIMEOUT' });
        await reanalyze(customer, fileId).expect(202);
      }
      await finishJob(fileId, { failureReason: 'QUEUE_TIMEOUT' });
      expect(
        analysisBody(await analysisOf(customer, fileId).expect(200)).canRetry,
      ).toBe(false);
      const res = await reanalyze(customer, fileId).expect(429);
      expect(code(res).details).toEqual({ reason: 'REANALYZE_LIMIT' });
    });

    it('옛 분석기 버전으로만 성공한 파일: 계산하지 않고 다시 분석할 수 있다 (-208)', async () => {
      const fileId = await completed(customer);
      await finishJob(fileId, { mesh: { analyzerVersion: 'old-v1' } });
      await harness.db
        .update(s.analysisJobs)
        .set({ analyzerVersion: 'old-v1' })
        .where(eq(s.analysisJobs.fileId, (await row(fileId)).id));
      expect(
        analysisBody(await analysisOf(customer, fileId).expect(200)),
      ).toMatchObject({
        status: 'SUCCEEDED',
        computable: false,
        notice: { code: 'ANALYSIS_FAILED' },
        canRetry: true,
      });
      await reanalyze(customer, fileId).expect(202);
      const jobs = await jobsOf(fileId);
      expect(jobs.at(-1)).toMatchObject({
        trigger: 'CUSTOMER_RETRY',
        analyzerVersion: ANALYZER_VERSION,
      });
    });

    it('대상이 아니면 409 ANALYSIS_NOT_RETRYABLE: 결과 있음·파싱 실패·수리 실패·업로드 완료 전', async () => {
      const cases: string[] = [];
      const ok = await completed(customer);
      await finishJob(ok, { mesh: {} });
      cases.push(ok);
      const broken = await completed(customer);
      await finishJob(broken, { failureReason: 'PARSE_ERROR' });
      cases.push(broken);
      const unrepaired = await completed(customer);
      await finishJob(unrepaired, { mesh: { repairStatus: 'FAILED' } });
      cases.push(unrepaired, (await uploaded(customer)).fileId);
      for (const fileId of cases) {
        const res = await reanalyze(customer, fileId).expect(409);
        expect(code(res).code).toBe('ANALYSIS_NOT_RETRYABLE');
      }
    });

    it('사양서·남의 파일 404, 삭제된 파일 410, 운영자 403', async () => {
      const spec = await completed(customer, {
        fileName: 'spec.png',
        kind: 'SPEC_DOC',
      });
      await reanalyze(customer, spec).expect(404);
      const fileId = await completed(customer);
      await finishJob(fileId, { failureReason: 'WORKER_ERROR' });
      await reanalyze(await registerAndLogin(harness), fileId).expect(404);
      await reanalyze(
        await registerAndLogin(harness, 'OPERATOR'),
        fileId,
      ).expect(403);
      await harness.db
        .update(s.uploadedFiles)
        .set({ deletedAt: new Date() })
        .where(eq(s.uploadedFiles.publicId, fileId));
      const res = await reanalyze(customer, fileId).expect(410);
      expect(code(res).code).toBe('FILE_DELETED');
    });

    it('비회원도 자기 파일을 다시 분석한다', async () => {
      const session = await guest();
      const fileId = await completed(session);
      await finishJob(fileId, { failureReason: 'WORKER_ERROR' });
      const res = await reanalyze(session, fileId).expect(202);
      expect(analysisBody(res).status).toBe('QUEUED');
    });

    it('동시에 두 번 요청해도 작업은 하나 (나머지는 409)', async () => {
      const fileId = await completed(customer);
      await finishJob(fileId, { failureReason: 'WORKER_ERROR' });
      const results = await Promise.all([
        reanalyze(customer, fileId),
        reanalyze(customer, fileId),
      ]);
      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
        202, 409,
      ]);
      expect(await jobsOf(fileId)).toHaveLength(2);
    });
  });

  describe('POST /admin/files/{fileId}/reanalyze (운영자)', () => {
    let staff: Actor;
    beforeAll(async () => {
      staff = await registerAndLogin(harness, 'ADMIN');
    });

    it('결과와 상관없이 새 작업, 파싱 실패로 INVALID인 파일도 된다', async () => {
      const fileId = await completed(customer);
      await finishJob(fileId, { failureReason: 'PARSE_ERROR' });
      await harness.db
        .update(s.uploadedFiles)
        .set({ status: 'INVALID' })
        .where(eq(s.uploadedFiles.publicId, fileId));
      const res = await adminReanalyze(staff, fileId).expect(202);
      expect(analysisBody(res)).toMatchObject({
        status: 'QUEUED',
        reused: false,
      });
      expect((await jobsOf(fileId)).map((j) => j.trigger)).toEqual([
        'UPLOAD',
        'OPERATOR_REANALYZE',
      ]);
    });

    it('고객 403, 사양서 404, 거절된 파일 410, 업로드 완료 전·진행 중 409', async () => {
      const queued = await completed(customer);
      await adminReanalyze(customer, queued).expect(403);
      const inProgress = await adminReanalyze(staff, queued).expect(409);
      expect(code(inProgress).code).toBe('ANALYSIS_IN_PROGRESS');
      const spec = await completed(customer, {
        fileName: 'spec.pdf',
        kind: 'SPEC_DOC',
      });
      await adminReanalyze(staff, spec).expect(404);
      const rejected = await uploaded(
        customer,
        {},
        { sizeBytes: 100 * MB + 1 },
      );
      await complete(customer, rejected.fileId).expect(413);
      await adminReanalyze(staff, rejected.fileId).expect(410);
      const pending = await uploaded(customer);
      const res = await adminReanalyze(staff, pending.fileId).expect(409);
      expect(code(res).code).toBe('ANALYSIS_NOT_RETRYABLE');
    });
  });

  describe('GET /files/{fileId}/download-url', () => {
    const getCall = () => storage.calls.find((c) => c.op === 'presignGet');

    it('가져오기 뒤에는 회원만 같은 미리보기와 mm 분석 결과를 조회한다', async () => {
      const session = await guest();
      const member = await registerAndLogin(harness);
      const fileId = await completed(session, {
        fileName: 'part.obj',
        unit: 'INCH',
      });
      await finishJob(fileId, {
        mesh: {
          previewStorageKey: 'analyses/claim/preview.stl',
          bboxXMm: '50.8',
        },
      });
      // 이 테스트는 견적 생성 정책 대신 가져오기와 두 조회 API의 권한을 검증한다.
      async function seedDraft(quoteNo: string, publicFileId: string) {
        const quoteId = uuidv7();
        await harness.db.insert(s.quotes).values({
          id: quoteId,
          quoteNo,
          guestSessionId: session.id,
          status: 'DRAFT',
        });
        await harness.db.insert(s.quoteItems).values({
          id: uuidv7(),
          quoteId,
          itemNo: 1,
          fileId: (await row(publicFileId)).id,
        });
      }
      const quoteNo = 'Q-261105-0056';
      await seedDraft(quoteNo, fileId);
      // 다른 견적이 남아 세션이 닫히지 않는 경우에도 가져온 파일의 권한은 사라져야 한다.
      const other = await completed(session);
      await seedDraft('Q-261105-0057', other);

      const preview = (actor: Actor) =>
        downloadUrl(actor, fileId, '?purpose=PREVIEW');
      const before = downloadUrlResponseSchema.parse(
        (await preview(session).expect(200)).body,
      );
      const measured = analysisBody(
        await analysisOf(session, fileId).expect(200),
      );
      expect(before.source).toBe('PREVIEW');
      expect(measured.bboxMm).toEqual({ x: 50.8, y: 20, z: 30 });
      await preview(member).expect(404);
      await analysisOf(member, fileId).expect(404);

      await as(http().post('/api/v1/guest-session/claim'), member)
        .set('Cookie', session.cookie)
        .send({ quoteNo })
        .expect(200);

      await preview(session).expect(404);
      await analysisOf(session, fileId).expect(404);
      const after = downloadUrlResponseSchema.parse(
        (await preview(member).expect(200)).body,
      );
      expect(after.source).toBe('PREVIEW');
      expect(
        analysisBody(await analysisOf(member, fileId).expect(200)).bboxMm,
      ).toEqual(measured.bboxMm);
      await getFile(session, other).expect(200);
    });

    it('원본: 고객이 직접 올린 파일은 1시간짜리 URL, 형식별 Content-Type·원본 이름 (5차 QA 24번, S15P31D110-452)', async () => {
      const fileId = await completed(customer, { fileName: '브래킷.stl' });
      const before = Date.now();
      const body = downloadUrlResponseSchema.parse(
        (await downloadUrl(customer, fileId).expect(200)).body,
      );
      const file = await row(fileId);
      expect(body.source).toBe('ORIGINAL');
      expect(body.url).toContain(file.storageKey);
      expect(Date.parse(body.expiresAt)).toBeGreaterThanOrEqual(
        before + 3_599_000,
      );
      expect(getCall()).toEqual({
        op: 'presignGet',
        key: file.storageKey,
        options: {
          contentType: 'model/stl',
          fileName: '브래킷.stl',
          expiresInSeconds: 3600,
        },
      });
    });

    it('PREVIEW: 미리보기 메시가 있으면 그 키를 STL로, 없으면 원본', async () => {
      // OBJ로 올려도 미리보기 메시는 binary STL이다 (AI 112)
      const fileId = await completed(customer, { fileName: 'part.obj' });
      const before = downloadUrlResponseSchema.parse(
        (await downloadUrl(customer, fileId, '?purpose=PREVIEW').expect(200))
          .body,
      );
      expect(before.source).toBe('ORIGINAL');
      await finishJob(fileId, {
        mesh: { previewStorageKey: 'analyses/k/a/preview.stl' },
      });
      storage.calls.length = 0;
      const after = downloadUrlResponseSchema.parse(
        (await downloadUrl(customer, fileId, '?purpose=PREVIEW').expect(200))
          .body,
      );
      expect(after.source).toBe('PREVIEW');
      expect(getCall()).toEqual({
        op: 'presignGet',
        key: 'analyses/k/a/preview.stl',
        options: {
          contentType: 'model/stl',
          fileName: 'part.stl',
          expiresInSeconds: 300,
        },
      });

      // 이름을 비운 파일은 fileId로 이름을 만든다
      await harness.db
        .update(s.uploadedFiles)
        .set({ originalName: null })
        .where(eq(s.uploadedFiles.publicId, fileId));
      storage.calls.length = 0;
      await downloadUrl(customer, fileId, '?purpose=PREVIEW').expect(200);
      expect(getCall()).toMatchObject({
        options: {
          contentType: 'model/stl',
          fileName: `${fileId}-preview.stl`,
        },
      });
    });

    it('purpose 오류 400, 업로드 완료 전 409, 삭제 410, 저장소 없음 503', async () => {
      const fileId = await completed(customer);
      await downloadUrl(customer, fileId, '?purpose=RAW').expect(400);
      const pending = await uploaded(customer);
      const notReady = await downloadUrl(customer, pending.fileId).expect(409);
      expect(code(notReady).code).toBe('FILE_NOT_READY');
      storage.failures.presignGet = new StorageUnavailableError();
      await downloadUrl(customer, fileId).expect(503);
      await harness.db
        .update(s.uploadedFiles)
        .set({ deletedAt: new Date() })
        .where(eq(s.uploadedFiles.publicId, fileId));
      await downloadUrl(customer, fileId).expect(410);
    });

    it('권한: 남의 것은 404, 운영자는 받는다, 사양서도 받는다', async () => {
      const spec = await completed(customer, {
        fileName: 'spec.pdf',
        kind: 'SPEC_DOC',
      });
      expect(
        downloadUrlResponseSchema.parse(
          (await downloadUrl(customer, spec).expect(200)).body,
        ).source,
      ).toBe('ORIGINAL');
      expect(getCall()?.options?.contentType).toBe('application/pdf');
      await downloadUrl(await registerAndLogin(harness), spec).expect(404);
      await downloadUrl(
        await registerAndLogin(harness, 'OPERATOR'),
        spec,
      ).expect(200);
    });

    it('이름이 비었으면(정리) fileId.확장자로 내려받는다', async () => {
      const fileId = await completed(customer);
      await harness.db
        .update(s.uploadedFiles)
        .set({ originalName: null })
        .where(eq(s.uploadedFiles.publicId, fileId));
      storage.calls.length = 0;
      await downloadUrl(customer, fileId).expect(200);
      expect(getCall()?.options?.fileName).toBe(`${fileId}.stl`);
    });
  });
});
