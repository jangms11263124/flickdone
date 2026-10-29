import { randomBytes, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Logger } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import { sha256Hex } from '../src/auth/auth-crypto';
import { CSRF_HEADER } from '../src/auth/csrf.guard';
import { GUEST_COOKIE } from '../src/auth/guest-session';
import { uuidv7 } from '../src/common/uuid';
import { PgListener } from '../src/db/pg-listener';
import * as s from '../src/db/schema';
import { AnalysisPostProcessor } from '../src/files/analysis-post-processor';
import { AnalysisWatcher } from '../src/files/analysis-watcher';
import { ShapeEmbeddingProvider } from '../src/quotes/quote-rag.service';
import {
  createOrderAuthHarness,
  registerAndLogin,
  type OrderAuthHarness,
} from './support/order-auth.fixture';
import { measured } from './support/quote-calculation.fixture';

/**
 * -155 2단계 동작표: 분석 완료 후처리·감시기 5·견적 SSE (docs/erd.md 3.11 5·3.13·7.5, docs/api.md 5장 SSE).
 * 워커의 완료 신호는 pg_notify로 흉내 내고, 감시기는 직접 부른다. SSE는 실제 HTTP로 연다
 */
const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

const VERSION = 'events-v2';
const VECTOR = [0.6, 0.8];
const UPDATED = 'data: {"type":"QUOTE_UPDATED"}';

class FakeEmbedding extends ShapeEmbeddingProvider {
  embeddingVersion: string | null = VERSION;
  embedShape = jest.fn<
    Promise<{ vector: number[]; embeddingVersion: string } | null>,
    [Record<string, number>, AbortSignal]
  >();

  reset() {
    this.embeddingVersion = VERSION;
    this.embedShape.mockReset();
    this.embedShape.mockResolvedValue({
      vector: VECTOR,
      embeddingVersion: VERSION,
    });
  }
}

type File = typeof s.uploadedFiles.$inferSelect;
type Owner = { ownerId: string } | { guestSessionId: string };
type Headers = Record<string, string>;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const ago = (ms: number) => new Date(Date.now() - ms);
const MINUTE = 60_000;

async function waitFor(check: () => Promise<boolean>, ms = 5_000) {
  const until = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > until) throw new Error('기다리던 상태가 오지 않음');
    await sleep(20);
  }
}

describeIfDb('분석 완료 후처리·견적 SSE (e2e)', () => {
  const embedding = new FakeEmbedding();
  let harness: OrderAuthHarness;
  let closed = false;
  let processor: AnalysisPostProcessor;
  let watcher: AnalysisWatcher;
  let listener: PgListener;
  let base: string;
  let member: { owner: Owner; headers: Headers };
  let guest: { owner: Owner; headers: Headers };
  let staff: Headers;
  let quoteClient: PoolClient;
  let signals: string[] = [];
  const streams: AbortController[] = [];

  beforeAll(async () => {
    harness = await createOrderAuthHarness((builder) =>
      builder.overrideProvider(ShapeEmbeddingProvider).useValue(embedding),
    );
    processor = harness.app.get(AnalysisPostProcessor);
    watcher = harness.app.get(AnalysisWatcher);
    listener = harness.app.get(PgListener);
    await harness.app.listen(0, '127.0.0.1');
    const server = harness.app.getHttpServer() as unknown as Server;
    const { port } = server.address() as AddressInfo;
    base = `http://127.0.0.1:${port}/api/v1`;

    const login = await registerAndLogin(harness);
    member = {
      owner: { ownerId: login.user.id },
      headers: { Authorization: login.authorization },
    };
    staff = {
      Authorization: (await registerAndLogin(harness, 'OPERATOR'))
        .authorization,
    };
    const token = randomBytes(32).toString('base64url');
    const [session] = await harness.db
      .insert(s.guestSessions)
      .values({
        id: uuidv7(),
        tokenHash: sha256Hex(token),
        expiresAt: new Date(Date.now() + 86_400_000),
      })
      .returning();
    guest = {
      owner: { guestSessionId: session!.id },
      headers: {
        Cookie: `${GUEST_COOKIE}=${token}`,
        [CSRF_HEADER]: 'XMLHttpRequest',
      },
    };

    quoteClient = await harness.db.$client.connect();
    quoteClient.on('notification', (message) => {
      if (message.channel === 'quote_events')
        signals.push(message.payload ?? '');
    });
    await quoteClient.query('LISTEN quote_events');
  }, 60_000);
  afterAll(async () => {
    if (closed) return;
    quoteClient?.release();
    await harness?.close();
  });
  beforeEach(async () => {
    embedding.reset();
    // 앞 테스트의 작업이 감시기 5의 대상이 되지 않게
    await harness.db.execute(
      sql`UPDATE analysis_jobs SET post_process_completed_at = now() WHERE post_process_completed_at IS NULL`,
    );
    await quoteSignals();
    signals = [];
  });
  afterEach(() => {
    for (const stream of streams.splice(0)) stream.abort();
  });

  /** 이 문장 전에 커밋된 견적 신호는 이 왕복이 끝나기 전에 도착한다 */
  async function quoteSignals(): Promise<string[]> {
    await quoteClient.query('SELECT 1');
    return signals;
  }

  async function file(owner: Owner = member.owner) {
    const id = randomUUID();
    const [row] = await harness.db
      .insert(s.uploadedFiles)
      .values({
        id,
        publicId: `fil_${id.slice(0, 18)}`,
        ...owner,
        kind: 'MODEL',
        format: 'STL',
        unit: 'MM',
        status: 'UPLOADED',
        originalName: 'events.stl',
        uploadKey: `uploads/${id}`,
        storageKey: `files/${id}`,
      })
      .returning();
    return row!;
  }

  /** files를 품목으로 쓰는 견적. removed면 품목을 뺀 상태 */
  async function quote(
    files: File[],
    options: { owner?: Owner; deleted?: boolean; removed?: boolean } = {},
  ) {
    const owner = options.owner ?? member.owner;
    const quoteNo = `Q-E${randomBytes(4).toString('hex')}`;
    const id = uuidv7();
    await harness.db.insert(s.quotes).values({
      id,
      quoteNo,
      ...('ownerId' in owner
        ? { customerId: owner.ownerId }
        : { guestSessionId: owner.guestSessionId }),
      status: 'DRAFT',
      deletedAt: options.deleted ? new Date() : null,
    });
    if (files.length)
      await harness.db.insert(s.quoteItems).values(
        files.map((f, index) => ({
          id: uuidv7(),
          quoteId: id,
          itemNo: index + 1,
          fileId: f.id,
          removedAt: options.removed ? new Date() : null,
        })),
      );
    return quoteNo;
  }

  /** 분석이 끝난(성공) 작업. 메시는 옛 버전 임베딩 */
  async function succeeded(
    target: File,
    patch: Partial<typeof s.meshAnalyses.$inferInsert> = {},
    finishedAt = new Date(),
  ) {
    return measured(harness, target, patch, finishedAt);
  }

  async function failed(target: File, finishedAt = new Date()) {
    const [job] = await harness.db
      .insert(s.analysisJobs)
      .values({
        id: randomUUID(),
        fileId: target.id,
        trigger: 'UPLOAD',
        analyzerVersion: 'fixture-v1',
        status: 'FAILED',
        failureReason: 'PARSE_ERROR',
        finishedAt,
        queueDeadlineAt: new Date(Date.now() + 30 * MINUTE),
        jobDeadlineAt: new Date(Date.now() + 90 * MINUTE),
      })
      .returning();
    return job!;
  }

  async function jobRow(id: string) {
    const [row] = await harness.db
      .select()
      .from(s.analysisJobs)
      .where(eq(s.analysisJobs.id, id));
    return row!;
  }

  async function meshRow(id: string) {
    const [row] = await harness.db
      .select()
      .from(s.meshAnalyses)
      .where(eq(s.meshAnalyses.id, id));
    return row!;
  }

  const notifyAnalysis = (payload: string) =>
    harness.db.execute(sql`SELECT pg_notify('analysis_events', ${payload})`);
  const notifyQuote = (quoteNo: string) =>
    harness.db.execute(sql`SELECT pg_notify('quote_events', ${quoteNo})`);

  /** 견적 SSE를 연다. next()는 다음 이벤트 덩어리(주석·data), 시간 안에 없으면 null, 끝나면 'END' */
  async function events(quoteNo: string, headers: Headers) {
    const controller = new AbortController();
    streams.push(controller);
    const res = await fetch(`${base}/quotes/${quoteNo}/events`, {
      headers,
      signal: controller.signal,
    });
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let reading: ReturnType<typeof reader.read> | undefined;
    async function next(ms = 3_000): Promise<string | null> {
      const until = Date.now() + ms;
      for (;;) {
        // Nest는 헤더 뒤에 빈 줄 하나를 먼저 보낸다
        buffer = buffer.replace(/^\n+/, '');
        const end = buffer.indexOf('\n\n');
        if (end >= 0) {
          const event = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          return event;
        }
        reading ??= reader.read();
        let timer: NodeJS.Timeout | undefined;
        const result = await Promise.race([
          reading,
          new Promise<null>((resolve) => {
            timer = setTimeout(resolve, Math.max(0, until - Date.now()), null);
          }),
        ]);
        clearTimeout(timer); // 남은 타이머가 Jest 종료를 붙잡지 않게
        if (!result) return null;
        reading = undefined;
        if (result.done) return 'END';
        buffer += decoder.decode(result.value, { stream: true });
      }
    }
    return { res, next };
  }

  describe('완료 후처리', () => {
    it('1·6: 완료 신호를 받으면 임베딩을 만들어 저장하고, 그 파일의 견적 SSE에 QUOTE_UPDATED, 완료 기록', async () => {
      const target = await file();
      const quoteNo = await quote([target]);
      const stream = await events(quoteNo, member.headers);
      expect(stream.res.status).toBe(200);
      const { job, analysis } = await succeeded(target);

      await notifyAnalysis(job.id);
      expect(await stream.next()).toContain(UPDATED);
      const done = await jobRow(job.id);
      expect(done.postProcessStartedAt).not.toBeNull();
      expect(done.postProcessCompletedAt).not.toBeNull();
      expect(done.postProcessAttempts).toBe(0);
      expect(await meshRow(analysis.id)).toMatchObject({
        embedding: VECTOR,
        embeddingVersion: VERSION,
      });
      expect(embedding.embedShape).toHaveBeenCalledWith(
        analysis.features,
        expect.any(AbortSignal),
      );
      expect(await quoteSignals()).toEqual([quoteNo]);
    });

    it('4: 같은 신호를 두 번 받거나 동시에 맡아도 한 곳만 처리한다', async () => {
      const target = await file();
      const { job } = await succeeded(target);
      await notifyAnalysis(job.id);
      await notifyAnalysis(job.id);
      await waitFor(
        async () => (await jobRow(job.id)).postProcessCompletedAt !== null,
      );
      expect(await processor.claim(job.id)).toBe(false);

      const other = await succeeded(await file());
      const claims = await Promise.all([
        processor.claim(other.job.id),
        processor.claim(other.job.id),
      ]);
      expect(claims.sort()).toEqual([false, true]);
      expect(embedding.embedShape).toHaveBeenCalledTimes(2);
    });

    it('5: 아직 끝나지 않은 작업의 신호는 무시한다', async () => {
      const target = await file();
      const { job } = await succeeded(target);
      await harness.db
        .update(s.analysisJobs)
        .set({ status: 'RUNNING', finishedAt: null })
        .where(eq(s.analysisJobs.id, job.id));
      expect(await processor.claim(job.id)).toBe(false);
      expect((await jobRow(job.id)).postProcessStartedAt).toBeNull();
      expect(embedding.embedShape).not.toHaveBeenCalled();
    });

    it('7: 활성 버전 임베딩이 있음·활성 버전 없음·분석 실패·수리 실패 → 임베딩 없이 신호와 완료', async () => {
      const current = await file();
      const repairFailed = await file();
      const failedFile = await file();
      const noVersion = await file();
      const quoteNo = await quote([
        current,
        repairFailed,
        failedFile,
        noVersion,
      ]);
      const jobs = [
        (await succeeded(current, { embeddingVersion: VERSION })).job,
        (await succeeded(repairFailed, { repairStatus: 'FAILED' })).job,
        await failed(failedFile),
      ];
      for (const job of jobs) expect(await processor.claim(job.id)).toBe(true);
      embedding.embeddingVersion = null;
      const last = await succeeded(noVersion);
      expect(await processor.claim(last.job.id)).toBe(true);

      for (const job of [...jobs, last.job])
        expect((await jobRow(job.id)).postProcessCompletedAt).not.toBeNull();
      expect(embedding.embedShape).not.toHaveBeenCalled();
      expect(await quoteSignals()).toEqual([
        quoteNo,
        quoteNo,
        quoteNo,
        quoteNo,
      ]);
    });

    it.each([
      [
        '제공자 오류',
        () => embedding.embedShape.mockRejectedValue(new Error('x')),
      ],
      [
        '0 벡터',
        () =>
          embedding.embedShape.mockResolvedValue({
            vector: [0, 0],
            embeddingVersion: VERSION,
          }),
      ],
      [
        '다른 버전',
        () =>
          embedding.embedShape.mockResolvedValue({
            vector: VECTOR,
            embeddingVersion: 'events-v1',
          }),
      ],
    ])(
      '8: 임베딩을 못 만들면(%s) 신호만 보내고 완료는 남기지 않는다',
      async (_, fail) => {
        fail();
        const target = await file();
        const quoteNo = await quote([target]);
        const { job, analysis } = await succeeded(target);
        expect(await processor.claim(job.id)).toBe(true);
        const row = await jobRow(job.id);
        expect(row.postProcessStartedAt).not.toBeNull();
        expect(row.postProcessCompletedAt).toBeNull();
        expect((await meshRow(analysis.id)).embeddingVersion).toBe(
          'quote-test-v1',
        );
        expect(await quoteSignals()).toEqual([quoteNo]);
      },
    );

    it('9: 임베딩을 만드는 사이 특징값이 바뀌었으면 저장하지 않는다', async () => {
      const { job, analysis } = await succeeded(await file());
      embedding.embedShape.mockImplementation(async () => {
        await harness.db
          .update(s.meshAnalyses)
          .set({ features: { volume: 2000 } })
          .where(eq(s.meshAnalyses.id, analysis.id));
        return { vector: VECTOR, embeddingVersion: VERSION };
      });
      expect(await processor.claim(job.id)).toBe(true);
      expect(await meshRow(analysis.id)).toMatchObject({
        embedding: [1, 0],
        embeddingVersion: 'quote-test-v1',
      });
    });

    it('10: 그 파일을 쓰는 견적마다 한 번 (버린 견적·뺀 품목 제외, 견적이 없으면 신호 없음)', async () => {
      const target = await file();
      const first = await quote([target]);
      const second = await quote([await file(), target]);
      await quote([target], { deleted: true });
      await quote([target], { removed: true });
      const { job } = await succeeded(target);
      expect(await processor.claim(job.id)).toBe(true);
      expect([...(await quoteSignals())].sort()).toEqual(
        [first, second].sort(),
      );

      signals = [];
      const alone = await succeeded(await file());
      expect(await processor.claim(alone.job.id)).toBe(true);
      expect(
        (await jobRow(alone.job.id)).postProcessCompletedAt,
      ).not.toBeNull();
      expect(await quoteSignals()).toEqual([]);
    });

    it('11: 처리 중 오류는 로그만 남기고 다음 신호를 계속 받는다', async () => {
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      await notifyAnalysis('not-a-uuid');
      await waitFor(() => Promise.resolve(error.mock.calls.length > 0));
      expect(String(error.mock.calls[0]![0])).toContain(
        '분석 완료 후처리 실패',
      );
      error.mockRestore();

      const { job } = await succeeded(await file());
      await notifyAnalysis(job.id);
      await waitFor(
        async () => (await jobRow(job.id)).postProcessCompletedAt !== null,
      );
    });
  });

  describe('감시기 5', () => {
    const stalled = async (
      started: Date | null,
      attempts = 0,
      finishedAt = ago(2 * MINUTE),
    ) => {
      const target = await file();
      const { job, analysis } = await succeeded(target, {}, finishedAt);
      await harness.db
        .update(s.analysisJobs)
        .set({ postProcessStartedAt: started, postProcessAttempts: attempts })
        .where(eq(s.analysisJobs.id, job.id));
      return { job, analysis, target };
    };

    it('12: 맡은 곳 없이 끝난 지 1분, 맡은 지 5분이 지나면 다시 맡아 후처리 (재처리 횟수 +1)', async () => {
      const never = await stalled(null);
      const stuck = await stalled(ago(6 * MINUTE), 1);
      const quoteNo = await quote([never.target]);

      expect(await watcher.recoverPostProcessing()).toEqual({
        retried: 2,
        gaveUp: 0,
      });
      for (const [{ job, analysis }, attempts] of [
        [never, 1],
        [stuck, 2],
      ] as const) {
        const row = await jobRow(job.id);
        expect(row.postProcessAttempts).toBe(attempts);
        expect(row.postProcessCompletedAt).not.toBeNull();
        expect(Date.now() - row.postProcessStartedAt!.getTime()).toBeLessThan(
          MINUTE,
        );
        expect((await meshRow(analysis.id)).embeddingVersion).toBe(VERSION);
      }
      expect(await quoteSignals()).toEqual([quoteNo]);
    });

    it('12: 다시 맡아도 임베딩을 못 만들면 완료 없이 남고 다음에 또 맡는다', async () => {
      embedding.embedShape.mockRejectedValue(new Error('x'));
      const { job } = await stalled(null);
      expect(await watcher.recoverPostProcessing()).toEqual({
        retried: 1,
        gaveUp: 0,
      });
      expect(await jobRow(job.id)).toMatchObject({
        postProcessAttempts: 1,
        postProcessCompletedAt: null,
      });
      // 맡은 지 5분 안이면 다시 맡지 않는다
      expect(await watcher.recoverPostProcessing()).toEqual({
        retried: 0,
        gaveUp: 0,
      });
    });

    it('13: 끝난 지 1분 안·맡은 지 5분 안·완료·진행 중 작업은 건드리지 않는다', async () => {
      const fresh = await stalled(null, 0, ago(30_000));
      const working = await stalled(ago(2 * MINUTE), 1);
      const done = await stalled(null);
      await harness.db
        .update(s.analysisJobs)
        .set({ postProcessCompletedAt: ago(MINUTE) })
        .where(eq(s.analysisJobs.id, done.job.id));
      const running = await stalled(null);
      await harness.db
        .update(s.analysisJobs)
        .set({ status: 'RUNNING', leaseUntil: new Date(Date.now() + MINUTE) })
        .where(eq(s.analysisJobs.id, running.job.id));
      const before = await Promise.all(
        [fresh, working, done, running].map(({ job }) => jobRow(job.id)),
      );

      expect(await watcher.recoverPostProcessing()).toEqual({
        retried: 0,
        gaveUp: 0,
      });
      const after = await Promise.all(
        [fresh, working, done, running].map(({ job }) => jobRow(job.id)),
      );
      expect(after).toEqual(before);
    });

    it('14: 재처리 3번을 다 쓴 작업이 또 멈추면 완료를 찍고 포기한다 (신호 없음)', async () => {
      const { job, target } = await stalled(ago(6 * MINUTE), 3);
      await quote([target]);
      expect(await watcher.recoverPostProcessing()).toEqual({
        retried: 0,
        gaveUp: 1,
      });
      const row = await jobRow(job.id);
      expect(row.postProcessCompletedAt).not.toBeNull();
      expect(row.postProcessAttempts).toBe(3);
      expect(embedding.embedShape).not.toHaveBeenCalled();
      expect(await quoteSignals()).toEqual([]);
    });

    it('15: 한 회차에 최대 10건, 여러 인스턴스가 동시에 돌아도 같은 작업은 한 번만 맡는다', async () => {
      const jobs = [];
      for (let i = 0; i < 12; i += 1) jobs.push((await stalled(null)).job);

      expect((await watcher.recoverPostProcessing()).retried).toBe(10);
      const results = await Promise.all([
        watcher.recoverPostProcessing(),
        watcher.recoverPostProcessing(),
      ]);
      expect(results.reduce((sum, r) => sum + r.retried, 0)).toBe(2);
      for (const job of jobs)
        expect((await jobRow(job.id)).postProcessAttempts).toBe(1);
      expect(embedding.embedShape).toHaveBeenCalledTimes(12);
    });

    // 감시기를 멈추므로 감시기를 쓰는 테스트 중 마지막
    it('종료가 시작되면 하던 한 건만 마치고 새 작업을 맡지 않는다', async () => {
      const jobs = [];
      for (let i = 0; i < 3; i += 1) jobs.push((await stalled(null)).job);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      embedding.embedShape.mockImplementation(async () => {
        await gate;
        return { vector: VECTOR, embeddingVersion: VERSION };
      });

      const recovering = watcher.recoverPostProcessing();
      await waitFor(() =>
        Promise.resolve(embedding.embedShape.mock.calls.length > 0),
      );
      const destroyed = watcher.onModuleDestroy();
      release();
      expect(await recovering).toEqual({ retried: 1, gaveUp: 0 });
      await destroyed;
      const attempts = await Promise.all(
        jobs.map(async ({ id }) => (await jobRow(id)).postProcessAttempts),
      );
      expect(attempts.sort()).toEqual([0, 0, 1]);
    });
  });

  describe('견적 SSE', () => {
    it('16·18: 회원·비회원이 자기 견적을 열면 이벤트 스트림, 그 견적 신호만 QUOTE_UPDATED', async () => {
      const mine = await quote([]);
      const other = await quote([]);
      const guests = await quote([], { owner: guest.owner });
      for (const [quoteNo, headers] of [
        [mine, member.headers],
        [guests, guest.headers],
      ] as const) {
        const stream = await events(quoteNo, headers);
        expect(stream.res.status).toBe(200);
        expect(stream.res.headers.get('content-type')).toMatch(
          /^text\/event-stream/,
        );
        expect(stream.res.headers.get('x-accel-buffering')).toBe('no');

        await notifyQuote(other);
        await notifyQuote(quoteNo);
        expect(await stream.next()).toContain(UPDATED);
        expect(await stream.next(300)).toBeNull();
      }
    });

    it('17: 인증 없음·다른 역할·남의·없는·버린 견적이면 스트림을 열지 않고 JSON 오류', async () => {
      const mine = await quote([]);
      const others = await quote([], { owner: guest.owner });
      const deleted = await quote([], { deleted: true });
      const cases: [string, Headers, number, string][] = [
        [mine, {}, 403, 'FORBIDDEN'], // 비회원 경로의 CSRF 헤더부터
        [
          mine,
          { [CSRF_HEADER]: 'XMLHttpRequest' },
          401,
          'GUEST_SESSION_REQUIRED',
        ],
        [mine, { Authorization: 'Bearer nope' }, 401, 'UNAUTHORIZED'],
        [mine, staff, 403, 'FORBIDDEN'],
        [others, member.headers, 404, 'NOT_FOUND'],
        [mine, guest.headers, 404, 'NOT_FOUND'],
        ['Q-NOPE', member.headers, 404, 'NOT_FOUND'],
        [deleted, member.headers, 404, 'NOT_FOUND'],
      ];
      for (const [quoteNo, headers, status, code] of cases) {
        const res = await fetch(`${base}/quotes/${quoteNo}/events`, {
          headers,
        });
        expect([quoteNo, res.status]).toEqual([quoteNo, status]);
        expect(res.headers.get('content-type')).toMatch(/^application\/json/);
        expect(await res.json()).toMatchObject({ error: { code } });
      }
    });

    it('2: 신호 연결이 끊기면 다시 연결하고, 열린 SSE에 QUOTE_UPDATED를 한 번 보낸다', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      listener.retryMs = 100;
      const quoteNo = await quote([]);
      const stream = await events(quoteNo, member.headers);

      const killed = await harness.db.execute(sql`
        SELECT pg_terminate_backend(pid) FROM pg_stat_activity
         WHERE application_name = 'flickdone-listener' AND datname = current_database()`);
      expect(killed.rows).toHaveLength(1);
      // L1: 이벤트 번호는 연결마다 1부터 (앞 테스트의 전송에 고정되지 않음)
      expect(await stream.next(5_000)).toBe(`id: 1\n${UPDATED}`);
      expect(warn.mock.calls.map((call) => String(call[0]))).toContainEqual(
        expect.stringContaining('DB 신호 연결 끊김'),
      );

      // 다시 연결된 뒤의 신호도 전달된다
      await notifyQuote(quoteNo);
      expect(await stream.next()).toBe(`id: 2\n${UPDATED}`);
      warn.mockRestore();
    });

    it('3: 앱이 꺼지면 열린 SSE가 끝나고 서버가 닫힌다', async () => {
      const stream = await events(await quote([]), member.headers);
      closed = true;
      quoteClient.release();
      await harness.close();
      expect(await stream.next(5_000)).toBe('END');
    });
  });
});
