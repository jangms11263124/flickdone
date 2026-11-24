import { randomBytes } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { eq, sql, type SQL } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import { sha256Hex } from '../src/auth/auth-crypto';
import { uuidv7 } from '../src/common/uuid';
import * as s from '../src/db/schema';
import { AnalysisPublisher } from '../src/files/analysis-publisher';
import {
  analysisRequested,
  enqueueAnalysis,
  type AnalysisTarget,
} from '../src/files/analysis-request';
import { AnalysisWatcher } from '../src/files/analysis-watcher';
import { PubSub, PubSubError } from '../src/pubsub/pubsub';
import {
  createOrderAuthHarness,
  type OrderAuthHarness,
} from './support/order-auth.fixture';
import { byCodeUnit } from './support/compare';

/**
 * -155 1단계 동작표: 분석 요청 발행기·감시기 (docs/erd.md 3.11, docs/api.md 12.1).
 * Pub/Sub는 가짜로 바꾸고 발행기·감시기는 runOnce를 직접 부른다. 시간은 작업 행의 시각을 과거로 옮겨 흉내 낸다
 */
const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

class FakePubSub extends PubSub {
  readonly configured = true;
  calls: unknown[][] = [];
  failure: Error | undefined;
  gate: Promise<void> | undefined;

  async publish(messages: readonly unknown[]): Promise<void> {
    this.calls.push([...messages]);
    await this.gate;
    if (this.failure) throw this.failure;
  }

  reset() {
    this.calls = [];
    this.failure = undefined;
    this.gate = undefined;
  }
}

type Job = typeof s.analysisJobs.$inferSelect;
type JobChange = Partial<Record<keyof Job, unknown>>;

const ago = (spec: string): SQL => sql`now() - ${spec}::interval`;
const later = (spec: string): SQL => sql`now() + ${spec}::interval`;

describeIfDb('분석 요청 발행기·감시기 (e2e)', () => {
  const pubsub = new FakePubSub();
  let harness: OrderAuthHarness;
  let publisher: AnalysisPublisher;
  let watcher: AnalysisWatcher;
  let guestSessionId: string;
  let listener: PoolClient;
  let notified: string[] = [];

  beforeAll(async () => {
    harness = await createOrderAuthHarness((builder) =>
      builder.overrideProvider(PubSub).useValue(pubsub),
    );
    publisher = harness.app.get(AnalysisPublisher);
    watcher = harness.app.get(AnalysisWatcher);
    const [session] = await harness.db
      .insert(s.guestSessions)
      .values({
        id: uuidv7(),
        tokenHash: sha256Hex(randomBytes(32).toString('base64url')),
        expiresAt: new Date(Date.now() + 86_400_000),
      })
      .returning();
    guestSessionId = session!.id;
    listener = await harness.db.$client.connect();
    listener.on('notification', (message) => {
      if (message.channel === 'analysis_events')
        notified.push(message.payload ?? '');
    });
    await listener.query('LISTEN analysis_events');
  }, 60_000);
  afterAll(async () => {
    listener?.release();
    await harness?.close();
  });
  beforeEach(async () => {
    pubsub.reset();
    // 앞 테스트의 작업·발행 행이 이번 테스트의 발행·감시 대상이 되지 않게
    await harness.db.execute(sql`
      UPDATE analysis_jobs SET status = 'FAILED', failure_reason = 'WORKER_ERROR', finished_at = now()
       WHERE status IN ('QUEUED', 'RUNNING')`);
    // 감시기 5(완료 후처리 복구)는 test/analysis-events.e2e-spec.ts에서 본다
    await harness.db.execute(
      sql`UPDATE analysis_jobs SET post_process_completed_at = now() WHERE post_process_completed_at IS NULL`,
    );
    await harness.db.execute(
      sql`UPDATE outbox_events SET status = 'PUBLISHED'`,
    );
    await received();
    notified = [];
  });

  /** 이 문장 전에 커밋된 알림은 이 왕복이 끝나기 전에 도착한다 */
  async function received(): Promise<string[]> {
    await listener.query('SELECT 1');
    return notified;
  }

  /**
   * 업로드 완료와 같은 경로로 작업·발행 행을 만들고, change로 시각·상태를 옮긴다.
   * 새 작업은 최대 1번만 시도하지만(ANALYSIS_MAX_ATTEMPTS), 감시기의 재발행은 워커가 시도를 늘린 작업
   * (동시 실행 메모리 초과 뒤 단독 재실행)에 그대로 쓰인다. 재발행 동작표는 시도가 남은 작업(3번)으로 본다
   */
  async function job(change: JobChange = {}) {
    return enqueued({ maxAttempts: 3, ...change });
  }

  async function enqueued(change: JobChange = {}) {
    const [file] = await harness.db
      .insert(s.uploadedFiles)
      .values({
        id: uuidv7(),
        publicId: `fil_${randomBytes(8).toString('hex')}`,
        guestSessionId,
        kind: 'MODEL',
        format: 'STL',
        uploadKey: `uploads/${randomBytes(16).toString('hex')}.stl`,
        storageKey: `files/${randomBytes(16).toString('hex')}.stl`,
        unit: 'MM',
        status: 'UPLOADED',
      })
      .returning();
    const target: AnalysisTarget = {
      id: file!.id,
      storageKey: file!.storageKey!,
      unit: 'MM',
    };
    const created = await harness.db.transaction((tx) =>
      enqueueAnalysis(tx, target, 'UPLOAD'),
    );
    if (Object.keys(change).length > 0)
      await harness.db
        .update(s.analysisJobs)
        .set(change as Partial<Job>)
        .where(eq(s.analysisJobs.id, created.id));
    return { id: created.id, payload: analysisRequested(created, target) };
  }

  async function jobRow(id: string) {
    const [row] = await harness.db
      .select()
      .from(s.analysisJobs)
      .where(eq(s.analysisJobs.id, id));
    return row!;
  }

  async function outbox(jobId: string) {
    const rows = await harness.db
      .select()
      .from(s.outboxEvents)
      .where(eq(s.outboxEvents.aggregateId, jobId));
    expect(rows).toHaveLength(1);
    return rows[0]!;
  }

  /** DB 시각 기준 남은 초 (음수면 지남) */
  async function secondsFromNow(
    column: SQL,
    table: 'outbox_events' | 'analysis_jobs',
    idColumn: string,
    id: string,
  ) {
    const result = await harness.db.execute<{ s: number }>(
      sql`SELECT extract(epoch FROM ${column} - now())::float AS s FROM ${sql.raw(table)} WHERE ${sql.raw(idColumn)} = ${id}`,
    );
    return result.rows[0]!.s;
  }
  const availableIn = (jobId: string) =>
    secondsFromNow(sql`available_at`, 'outbox_events', 'aggregate_id', jobId);
  const publishedAgo = async (jobId: string) =>
    -(await secondsFromNow(
      sql`last_published_at`,
      'analysis_jobs',
      'id',
      jobId,
    ));

  describe('발행기', () => {
    it('1·5: 대기·실행 중 작업의 행을 Base64 JSON으로 발행 → PUBLISHED, 작업의 마지막 발행 시각 기록', async () => {
      const queued = await job();
      const running = await job({
        status: 'RUNNING',
        attempts: 1,
        leaseUntil: later('3 minutes'),
      });

      expect(await publisher.runOnce()).toBe(2);
      expect(pubsub.calls).toHaveLength(1);
      expect(pubsub.calls[0]).toEqual(
        expect.arrayContaining([queued.payload, running.payload]),
      );
      for (const { id } of [queued, running]) {
        const row = await outbox(id);
        expect(row).toMatchObject({
          status: 'PUBLISHED',
          publishAttempts: 1,
          lastError: null,
        });
        expect(row.publishedAt).not.toBeNull();
        expect(await publishedAgo(id)).toBeLessThan(5);
      }
      expect(await publisher.runOnce()).toBe(0);
    });

    it('5: 이미 끝난 작업의 행은 보내지 않고 PENDING으로 둔다', async () => {
      const failed = await job({
        status: 'FAILED',
        failureReason: 'PARSE_ERROR',
        finishedAt: ago('1 minute'),
      });
      expect(await publisher.runOnce()).toBe(0);
      expect(pubsub.calls).toHaveLength(0);
      expect((await outbox(failed.id)).status).toBe('PENDING');
    });

    it('2: 한 요청에 최대 10건, 남은 행은 다음 회차', async () => {
      for (let i = 0; i < 12; i += 1) await job();
      expect(await publisher.runOnce()).toBe(10);
      expect(await publisher.runOnce()).toBe(2);
      expect(await publisher.runOnce()).toBe(0);
      expect(pubsub.calls.map((call) => call.length)).toEqual([10, 2]);
    });

    it('3·6·8: 실패하면 PENDING, 코드만 기록, 5초·30초·60초 뒤 다시. 시각 전에는 건너뜀', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn');
      const { id, payload } = await job();
      pubsub.failure = new PubSubError('PUBSUB_HTTP_503');

      const waits: number[] = [];
      for (let attempt = 1; attempt <= 4; attempt += 1) {
        expect(await publisher.runOnce()).toBe(0);
        const row = await outbox(id);
        expect(row).toMatchObject({
          status: 'PENDING',
          publishAttempts: attempt,
          lastError: 'PUBSUB_HTTP_503',
        });
        waits.push(await availableIn(id));
        // 6: 다시 보낼 시각 전에는 집지 않는다
        expect(await publisher.runOnce()).toBe(0);
        expect(pubsub.calls).toHaveLength(attempt);
        await harness.db
          .update(s.outboxEvents)
          .set({ availableAt: ago('1 second') })
          .where(eq(s.outboxEvents.aggregateId, id));
      }
      const expected = [5, 30, 60, 60];
      waits.forEach((wait, i) => {
        expect(wait).toBeGreaterThan(expected[i]! - 3);
        expect(wait).toBeLessThanOrEqual(expected[i]!);
      });
      expect((await jobRow(id)).lastPublishedAt).toBeNull();
      // 8: 로그에도 메시지 원문(저장 키)이 없다
      const logged = warn.mock.calls.map((call) => String(call[0])).join('\n');
      expect(logged).toContain('PUBSUB_HTTP_503');
      expect(logged).not.toContain(payload.storageKey);
      warn.mockRestore();

      // PubSubError가 아닌 오류도 원문 대신 고정 코드
      pubsub.failure = new Error(`boom ${payload.storageKey}`);
      expect(await publisher.runOnce()).toBe(0);
      expect((await outbox(id)).lastError).toBe('PUBLISH_FAILED');

      pubsub.failure = undefined;
      await harness.db
        .update(s.outboxEvents)
        .set({ availableAt: ago('1 second') })
        .where(eq(s.outboxEvents.aggregateId, id));
      expect(await publisher.runOnce()).toBe(1);
      expect(await outbox(id)).toMatchObject({
        status: 'PUBLISHED',
        publishAttempts: 6,
        lastError: null,
      });
    });

    it('4: 발행 중인 행은 30초 동안 다른 발행기가 집지 않는다', async () => {
      const { id } = await job();
      let release!: () => void;
      pubsub.gate = new Promise((resolve) => (release = resolve));

      const first = publisher.runOnce();
      while (pubsub.calls.length === 0)
        await new Promise((resolve) => setTimeout(resolve, 10));
      expect(await publisher.runOnce()).toBe(0);
      expect(pubsub.calls).toHaveLength(1);
      const wait = await availableIn(id);
      expect(wait).toBeGreaterThan(25);
      expect(wait).toBeLessThanOrEqual(30);

      release();
      expect(await first).toBe(1);
      expect((await outbox(id)).status).toBe('PUBLISHED');
    });
  });

  describe('감시기 실패 처리', () => {
    it('10·11·12: 전체 기한이 지나면 FAILED — 시도 0번이면 QUEUE_TIMEOUT, 아니면 WORKER_ERROR', async () => {
      const deadline = { jobDeadlineAt: ago('1 second') };
      const never = await job(deadline);
      const waiting = await job({
        ...deadline,
        attempts: 1,
        nextAttemptAt: later('1 minute'),
        lastError: 'TRANSIENT',
      });
      const expired = await job({
        ...deadline,
        status: 'RUNNING',
        attempts: 2,
        leaseUntil: ago('2 seconds'),
      });

      expect(await watcher.runOnce()).toEqual({ failed: 3, republished: 0 });
      expect(await jobRow(never.id)).toMatchObject({
        status: 'FAILED',
        failureReason: 'QUEUE_TIMEOUT',
        lastError: null,
      });
      expect(await jobRow(waiting.id)).toMatchObject({
        status: 'FAILED',
        failureReason: 'WORKER_ERROR',
        lastError: 'TRANSIENT',
        nextAttemptAt: null,
      });
      const ended = await jobRow(expired.id);
      expect(ended).toMatchObject({
        status: 'FAILED',
        failureReason: 'WORKER_ERROR',
        lastError: '점유 만료(시도 2)',
        leaseUntil: null,
      });
      expect(ended.finishedAt).not.toBeNull();
      // 21: 끝난 작업마다 완료 신호
      expect([...(await received())].sort(byCodeUnit)).toEqual(
        [never.id, waiting.id, expired.id].sort(byCodeUnit),
      );
    });

    it('13·14: 시도 0번인 채 첫 대기 30분이 지나면 QUEUE_TIMEOUT, 재시도 대기 중이면 그대로', async () => {
      const deadline = { queueDeadlineAt: ago('1 second') };
      const never = await job(deadline);
      const waiting = await job({
        ...deadline,
        attempts: 1,
        nextAttemptAt: later('1 minute'),
      });

      expect(await watcher.runOnce()).toEqual({ failed: 1, republished: 0 });
      expect(await jobRow(never.id)).toMatchObject({
        status: 'FAILED',
        failureReason: 'QUEUE_TIMEOUT',
      });
      expect((await jobRow(waiting.id)).status).toBe('QUEUED');
      expect(await received()).toEqual([never.id]);
    });

    it('15: 점유가 만료됐고 시도를 다 썼으면 WORKER_ERROR', async () => {
      const { id } = await job({
        status: 'RUNNING',
        attempts: 3,
        leaseUntil: ago('1 second'),
      });
      expect(await watcher.runOnce()).toEqual({ failed: 1, republished: 0 });
      expect(await jobRow(id)).toMatchObject({
        status: 'FAILED',
        failureReason: 'WORKER_ERROR',
        lastError: '점유 만료(시도 3)',
      });
      expect(await received()).toEqual([id]);
    });

    it('새 작업은 최대 1번: 첫 시도의 점유가 만료되면 다시 보내지 않고 WORKER_ERROR', async () => {
      const { id } = await enqueued();
      expect(await jobRow(id)).toMatchObject({ maxAttempts: 1, attempts: 0 });
      await harness.db
        .update(s.analysisJobs)
        .set({ status: 'RUNNING', attempts: 1, leaseUntil: ago('1 second') })
        .where(eq(s.analysisJobs.id, id));
      expect(await watcher.runOnce()).toEqual({ failed: 1, republished: 0 });
      expect(await jobRow(id)).toMatchObject({
        status: 'FAILED',
        failureReason: 'WORKER_ERROR',
        lastError: '점유 만료(시도 1)',
      });
      expect(await received()).toEqual([id]);
    });

    it('22: 이미 끝난 작업은 기한이 지나도 손대지 않는다', async () => {
      const { id } = await job({
        status: 'FAILED',
        failureReason: 'PARSE_ERROR',
        finishedAt: ago('2 hours'),
        jobDeadlineAt: ago('1 hour'),
        queueDeadlineAt: ago('1 hour'),
        postProcessCompletedAt: ago('2 hours'),
      });
      const before = await jobRow(id);
      expect(await watcher.runOnce()).toEqual({ failed: 0, republished: 0 });
      expect(await jobRow(id)).toEqual(before);
      expect(await received()).toEqual([]);
    });
  });

  async function expectRepublished(id: string, lastError: string | null) {
    expect(await outbox(id)).toMatchObject({ status: 'PENDING' });
    expect(await availableIn(id)).toBeLessThanOrEqual(0);
    expect(await publishedAgo(id)).toBeLessThan(5);
    expect((await jobRow(id)).lastError).toBe(lastError);
  }

  describe('감시기 재발행', () => {
    it('16: 점유 만료 + 시도 남음 + 마지막 발행 1분 넘음(또는 없음) → 재발행, 발행기가 다시 보낸다', async () => {
      const published = await job({
        status: 'RUNNING',
        attempts: 1,
        leaseUntil: ago('1 second'),
        queuedAt: ago('5 minutes'),
        lastPublishedAt: ago('2 minutes'),
      });
      await harness.db
        .update(s.outboxEvents)
        .set({ status: 'PUBLISHED' })
        .where(eq(s.outboxEvents.aggregateId, published.id));
      // 로컬 워커처럼 발행 없이 점유된 작업
      const unpublished = await job({
        status: 'RUNNING',
        attempts: 2,
        leaseUntil: ago('1 second'),
        queuedAt: ago('5 minutes'),
      });

      expect(await watcher.runOnce()).toEqual({ failed: 0, republished: 2 });
      await expectRepublished(published.id, '점유 만료(시도 1)');
      await expectRepublished(unpublished.id, '점유 만료(시도 2)');
      expect((await jobRow(published.id)).status).toBe('RUNNING');
      expect(await received()).toEqual([]);

      expect(await publisher.runOnce()).toBe(2);
      expect(pubsub.calls[0]).toEqual(
        expect.arrayContaining([published.payload, unpublished.payload]),
      );
    });

    it('17: 마지막 발행이 1분 안이거나 점유가 아직 유효하면 그대로', async () => {
      const recent = await job({
        status: 'RUNNING',
        attempts: 1,
        leaseUntil: ago('1 second'),
        queuedAt: ago('5 minutes'),
        lastPublishedAt: ago('30 seconds'),
      });
      const live = await job({
        status: 'RUNNING',
        attempts: 1,
        leaseUntil: later('2 minutes'),
        queuedAt: ago('5 minutes'),
        lastPublishedAt: ago('5 minutes'),
      });
      await harness.db.execute(
        sql`UPDATE outbox_events SET status = 'PUBLISHED'`,
      );

      expect(await watcher.runOnce()).toEqual({ failed: 0, republished: 0 });
      for (const { id } of [recent, live]) {
        expect((await outbox(id)).status).toBe('PUBLISHED');
        expect((await jobRow(id)).lastError).toBeNull();
      }
    });

    it('18·19·20: 재시도 시각이 지난 대기 작업과 1분 넘게 한 번도 못 보낸 작업만 재발행, 첫 발행 전 1분과 재시도 시각 전은 그대로', async () => {
      const neverSent = await job({ queuedAt: ago('2 minutes') });
      const retry = await job({
        attempts: 1,
        nextAttemptAt: ago('1 second'),
        queuedAt: ago('5 minutes'),
        lastPublishedAt: ago('2 minutes'),
        lastError: 'TRANSIENT',
      });
      const fresh = await job({ queuedAt: ago('30 seconds') });
      const notYet = await job({
        attempts: 1,
        nextAttemptAt: later('30 seconds'),
        queuedAt: ago('5 minutes'),
        lastPublishedAt: ago('2 minutes'),
      });
      await harness.db.execute(
        sql`UPDATE outbox_events SET status = 'PUBLISHED'`,
      );

      expect(await watcher.runOnce()).toEqual({ failed: 0, republished: 2 });
      await expectRepublished(retry.id, 'TRANSIENT');
      await expectRepublished(neverSent.id, null);
      for (const { id } of [fresh, notYet])
        expect((await outbox(id)).status).toBe('PUBLISHED');
      expect((await jobRow(fresh.id)).lastPublishedAt).toBeNull();
    });

    it('실패 처리가 100건 제한으로 남긴 작업(첫 대기 기한 초과·시도 소진)은 재발행하지 않고 다음 회차에 끝낸다', async () => {
      // 실패 처리는 전체 기한 순으로 100건씩 → 기한이 더 이른 작업 100건을 앞에 둔다
      await Promise.all(
        Array.from({ length: 100 }, () =>
          job({ jobDeadlineAt: ago('1 second') }),
        ),
      );
      const queueTimedOut = await job({
        queuedAt: ago('31 minutes'),
        queueDeadlineAt: ago('1 minute'),
      });
      const exhausted = await job({
        attempts: 3,
        nextAttemptAt: ago('1 second'),
        queuedAt: ago('5 minutes'),
        lastPublishedAt: ago('2 minutes'),
      });
      await harness.db.execute(
        sql`UPDATE outbox_events SET status = 'PUBLISHED'`,
      );

      expect(await watcher.runOnce()).toEqual({ failed: 100, republished: 0 });
      for (const { id } of [queueTimedOut, exhausted]) {
        expect((await outbox(id)).status).toBe('PUBLISHED');
        expect((await jobRow(id)).status).toBe('QUEUED');
      }

      expect(await watcher.runOnce()).toEqual({ failed: 2, republished: 0 });
      expect(await jobRow(queueTimedOut.id)).toMatchObject({
        status: 'FAILED',
        failureReason: 'QUEUE_TIMEOUT',
      });
      expect(await jobRow(exhausted.id)).toMatchObject({
        status: 'FAILED',
        failureReason: 'WORKER_ERROR',
      });
    });
  });

  describe('감시기 동시 실행', () => {
    it('발행 중에 감시기가 재발행으로 되돌린 행은 발행 결과가 덮어쓰지 않는다 (다시 보냄)', async () => {
      const { id } = await job({ queuedAt: ago('5 minutes') });
      let release!: () => void;
      pubsub.gate = new Promise((resolve) => (release = resolve));

      const sending = publisher.runOnce();
      while (pubsub.calls.length === 0)
        await new Promise((resolve) => setTimeout(resolve, 10));
      expect(await watcher.runOnce()).toEqual({ failed: 0, republished: 1 });
      release();
      await sending;

      expect((await outbox(id)).status).toBe('PENDING');
      expect(await availableIn(id)).toBeLessThanOrEqual(0);
      expect(await publisher.runOnce()).toBe(1);
      expect(pubsub.calls).toHaveLength(2);
      expect((await outbox(id)).status).toBe('PUBLISHED');
    });

    it('23: 두 번 동시에 돌아도 같은 작업을 한 번만 실패·재발행한다', async () => {
      const timedOut = await job({ queueDeadlineAt: ago('1 second') });
      const retry = await job({
        attempts: 1,
        nextAttemptAt: ago('1 second'),
        queuedAt: ago('5 minutes'),
        lastPublishedAt: ago('2 minutes'),
      });

      const results = await Promise.all([watcher.runOnce(), watcher.runOnce()]);
      expect(results.reduce((sum, r) => sum + r.failed, 0)).toBe(1);
      expect(results.reduce((sum, r) => sum + r.republished, 0)).toBe(1);
      expect(await received()).toEqual([timedOut.id]);
      expect((await jobRow(retry.id)).status).toBe('QUEUED');
    });

    it('24: 다른 연결(워커)이 잠근 작업은 건너뛰고 다음 회차에 처리한다', async () => {
      const { id } = await job({ queueDeadlineAt: ago('1 second') });
      await harness.db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT id FROM analysis_jobs WHERE id = ${id} FOR UPDATE`,
        );
        expect(await watcher.runOnce()).toEqual({ failed: 0, republished: 0 });
      });
      expect(await watcher.runOnce()).toEqual({ failed: 1, republished: 0 });
      expect((await jobRow(id)).failureReason).toBe('QUEUE_TIMEOUT');
    });
  });
});
