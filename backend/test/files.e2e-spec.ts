import { randomBytes } from 'node:crypto';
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
  beforeEach(() => storage.reset());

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
      .where(eq(s.analysisJobs.fileId, file.id));
  }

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

    it('비회원: 세션 쿠키 + X-Requested-With면 받고 쿠키를 다시 내린다. 헤더가 없으면 403', async () => {
      const session = await guest();
      const res = await uploadUrl(session).expect(201);
      expect(String(res.headers['set-cookie'])).toContain(`${GUEST_COOKIE}=`);
      await http()
        .post('/api/v1/files/upload-url')
        .set('Cookie', session.cookie)
        .send({ fileName: 'a.stl', sizeBytes: 1, kind: 'MODEL', unit: 'MM' })
        .expect(403);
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
      await getFile(admin, fileId).expect(200);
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
      await complete(session, fileId).expect(200);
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

    it('동시에 두 번 불러도 한 요청만 복사하고 작업은 하나', async () => {
      const { fileId } = await uploaded(customer);
      const [a, b] = await Promise.all([
        complete(customer, fileId),
        complete(customer, fileId),
      ]);
      expect([a.status, b.status]).toEqual([200, 200]);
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
    it('1시간 지난 업로드 중 파일만 삭제 처리 → 비회원 자리가 풀리고 늦은 complete는 410', async () => {
      const session = await guest();
      const stale = await uploaded(session);
      const fresh = await uploaded(session);
      const done = await uploaded(session);
      await complete(session, done.fileId).expect(200);
      await harness.db
        .update(s.uploadedFiles)
        .set({ createdAt: sql`now() - interval '61 minutes'` })
        .where(
          sql`${s.uploadedFiles.publicId} IN (${stale.fileId}, ${done.fileId})`,
        );

      await harness.app.get(UploadCleanup).runOnce();

      expect((await row(stale.fileId)).deletedAt).not.toBeNull();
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
      expect(held?.n).toBe(2);
    });
  });
});
