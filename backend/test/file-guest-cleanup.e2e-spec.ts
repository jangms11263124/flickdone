import { randomBytes, randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { eq, sql, type SQL } from 'drizzle-orm';
import request from 'supertest';
import { sha256Hex } from '../src/auth/auth-crypto';
import { GuestCleanup } from '../src/auth/guest-cleanup';
import type { ErrorBody } from '../src/common/api-error';
import { uuidv7 } from '../src/common/uuid';
import * as s from '../src/db/schema';
import { writePolicySnapshot } from '../src/db/seed/import-policy';
import { FilePurge } from '../src/files/file-purge';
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
  type OrderLogin,
} from './support/order-auth.fixture';
import { samplePricingPolicy } from './support/pricing-policy.sample';

/**
 * -189 동작표: 사양서 24시간 정리 (docs/erd.md 4.3)·원본 삭제 (1.3)·비회원 세션 정리 (5.12).
 * 타이머 대신 runOnce·purgeExpired·deleteEmpty를 직접 부르고, 시간은 행의 시각을 과거로 옮겨 흉내 낸다.
 * 한계: 잠근 뒤 새 문장으로 다시 확인하는 부분(잠금 직전에 커밋된 첨부·파일)은 SKIP LOCKED 때문에 순서를 맞춰 재현할 수 없다.
 * 6번·27번은 잠긴 행을 건너뛰는 것만 확인한다
 */
const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

const ago = (spec: string): SQL => sql`now() - ${spec}::interval`;
const later = (spec: string): SQL => sql`now() + ${spec}::interval`;
type Owner = { guestSessionId: string } | { ownerId: string };
type FilePatch = Partial<typeof s.uploadedFiles.$inferInsert>;

describeIfDb('파일·비회원 정리 작업 (e2e)', () => {
  const storage = new FakeObjectStorage();
  let harness: OrderAuthHarness;
  let member: OrderLogin;
  let policyId: string;
  let sequence = 0;

  beforeAll(async () => {
    harness = await createOrderAuthHarness((builder) =>
      builder.overrideProvider(ObjectStorage).useValue(storage),
    );
    await harness.db.transaction((tx) =>
      writePolicySnapshot(tx, samplePricingPolicy, {}),
    );
    const [policy] = await harness.db
      .select({ id: s.pricingPolicies.id })
      .from(s.pricingPolicies)
      .where(eq(s.pricingPolicies.status, 'ACTIVE'));
    policyId = policy!.id;
    member = await registerAndLogin(harness);
  }, 60_000);
  afterAll(() => harness?.close());
  beforeEach(async () => {
    storage.reset();
    await harness.db.execute(sql`DELETE FROM rate_limit_counters`);
  });

  async function session(expiresAt: SQL = later('1 day')) {
    const [row] = await harness.db
      .insert(s.guestSessions)
      .values({
        id: uuidv7(),
        tokenHash: sha256Hex(randomBytes(32).toString('base64url')),
        expiresAt,
      })
      .returning();
    return row!.id;
  }

  async function file(owner: Owner, patch: FilePatch = {}) {
    const id = randomUUID();
    await harness.db.insert(s.uploadedFiles).values({
      id,
      publicId: `fil_${id.slice(0, 18)}`,
      ...owner,
      kind: 'MODEL',
      format: 'STL',
      unit: 'MM',
      status: 'UPLOADED',
      originalName: 'part.stl',
      uploadKey: `uploads/${id}`,
      storageKey: `files/${id}`,
      ...patch,
    });
    return id;
  }
  const spec = (owner: Owner, patch: FilePatch = {}) =>
    file(owner, {
      kind: 'SPEC_DOC',
      format: 'PDF',
      originalName: 'spec.pdf',
      ...patch,
    });

  const customer = (o: Owner) =>
    'ownerId' in o ? { customerId: o.ownerId } : o;

  /** 고객이 쓴 글이 모두 들어 있는 견적: 품목 1개, 리비전 품목 1개, AI 해석 기록 1개 */
  async function quote(
    owner: Owner,
    options: { fileId?: string; specFileId?: string; deleted?: boolean } = {},
  ) {
    sequence += 1;
    const id = uuidv7();
    await harness.db.insert(s.quotes).values({
      id,
      quoteNo: `Q-C${Date.now() % 1e6}-${sequence}`,
      ...customer(owner),
      status: options.fileId ? 'QUOTED' : 'DRAFT',
      currentRevisionNo: options.fileId ? 1 : null,
      requestText: '홍길동 010-1234-5678 회색으로',
      customerNote: '빨리 부탁',
      specFileId: options.specFileId ?? null,
      deletedAt: options.deleted ? new Date() : null,
    });
    await harness.db.insert(s.aiCallLogs).values({
      id: uuidv7(),
      kind: 'INTERPRET',
      quoteId: id,
      inputText: '회색 PLA 3개',
      rawOutput: '{"materialCode":"GREY"}',
      result: { questions: [] },
      model: 'qwen',
    });
    if (options.fileId) await quotedItem(id, options.fileId);
    return id;
  }

  /** 요청 원문이 있는 품목 1개와 그 리비전 품목 */
  async function quotedItem(quoteId: string, fileId: string) {
    const itemId = uuidv7();
    await harness.db.insert(s.quoteItems).values({
      id: itemId,
      quoteId,
      itemNo: 1,
      fileId,
      requestedMaterialText: '투명 레진',
      requestedFinishText: '광택',
    });
    const revisionId = uuidv7();
    await harness.db.insert(s.quoteRevisions).values({
      id: revisionId,
      quoteId,
      revisionNo: 1,
      pricingPolicyId: policyId,
      machineProfileCode: 'FORM4',
      createdByType: 'CUSTOMER',
      vatRate: '0.1',
    });
    await harness.db.insert(s.quoteRevisionItems).values({
      id: uuidv7(),
      quoteRevisionId: revisionId,
      quoteId,
      quoteItemId: itemId,
      itemNo: 1,
      fileId,
      calcStatus: 'COMPUTED',
      requestedMaterialText: '투명 레진',
      requestedFinishText: '광택',
    });
  }

  async function idempotencyKey(type: 'GUEST' | 'USER', scopeId: string) {
    await harness.db.insert(s.idempotencyKeys).values({
      scopeType: type,
      scopeId,
      key: `k-${randomUUID()}`,
      requestHash: 'a'.repeat(64),
      ownerToken: randomUUID(),
      lockedUntil: ago('1 minute'),
      expiresAt: later('1 hour'),
    });
  }

  async function fileRow(id: string) {
    const [row] = await harness.db
      .select()
      .from(s.uploadedFiles)
      .where(eq(s.uploadedFiles.id, id));
    return row!;
  }

  async function sessionRow(id: string) {
    const [row] = await harness.db
      .select()
      .from(s.guestSessions)
      .where(eq(s.guestSessions.id, id));
    return row;
  }

  /** 견적에 남은 고객 원문 (견적·품목·리비전 품목·AI 기록) */
  async function texts(quoteId: string) {
    const { rows } = await harness.db.execute<Record<string, unknown>>(sql`
      SELECT q.request_text, q.customer_note,
             (SELECT array_agg(concat(requested_material_text, '|', requested_finish_text))
                FROM quote_items WHERE quote_id = q.id) AS items,
             (SELECT array_agg(concat(requested_material_text, '|', requested_finish_text))
                FROM quote_revision_items WHERE quote_id = q.id) AS revision_items,
             (SELECT array_agg(concat(input_text, '|', raw_output, '|', result::text))
                FROM ai_call_logs WHERE quote_id = q.id) AS logs
        FROM quotes q WHERE q.id = ${quoteId}`);
    return rows[0];
  }
  const cleared = {
    request_text: null,
    customer_note: null,
    items: ['|'],
    revision_items: ['|'],
    logs: ['||'],
  };

  async function keyScopes() {
    const rows = await harness.db
      .select({ scopeId: s.idempotencyKeys.scopeId })
      .from(s.idempotencyKeys);
    return rows.map((row) => row.scopeId);
  }

  describe('사양서 24시간 정리', () => {
    const run = () => harness.app.get(UploadCleanup).runOnce();
    const age = (id: string, spec: string) =>
      harness.db
        .update(s.uploadedFiles)
        .set({ createdAt: ago(spec) })
        .where(eq(s.uploadedFiles.id, id));

    it('1·2·3·4·5: 24시간 지나도록 견적에 한 번도 붙지 않은 사양서만 삭제 처리하고(회원·비회원 모두), 이미 지운 행의 시각은 그대로', async () => {
      const owner = { ownerId: member.user.id };
      const stale = await spec(owner);
      const guestStale = await spec({ guestSessionId: await session() });
      const fresh = await spec(owner);
      const attached = await spec(owner);
      const discarded = await spec(owner);
      const model = await file(owner);
      const deletedAt = new Date('2026-01-02T03:04:05.000Z');
      const replaced = await spec(owner, { deletedAt });
      await quote(owner, { specFileId: attached });
      await quote(owner, { specFileId: discarded, deleted: true });
      for (const id of [
        stale,
        guestStale,
        attached,
        discarded,
        model,
        replaced,
      ])
        await age(id, '25 hours');
      await age(fresh, '23 hours');

      expect((await run()).specs).toBe(2);

      for (const id of [stale, guestStale])
        expect((await fileRow(id)).deletedAt).not.toBeNull();
      for (const id of [fresh, attached, discarded, model])
        expect((await fileRow(id)).deletedAt).toBeNull();
      expect((await fileRow(replaced)).deletedAt).toEqual(deletedAt);
    });

    it('6: 붙이는 요청이 파일 행을 잡고 있으면 건너뛰고, 붙은 뒤에는 다음 회차에도 지우지 않는다', async () => {
      const owner = { ownerId: member.user.id };
      const id = await spec(owner);
      await age(id, '25 hours');

      await harness.db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT 1 FROM uploaded_files WHERE id = ${id} FOR UPDATE`,
        );
        expect((await run()).specs).toBe(0);
        await tx.insert(s.quotes).values({
          id: uuidv7(),
          quoteNo: `Q-L${Date.now() % 1e6}`,
          customerId: member.user.id,
          specFileId: id,
        });
      });

      expect((await run()).specs).toBe(0);
      expect((await fileRow(id)).deletedAt).toBeNull();
    });

    it('7: 정리가 먼저 지우면 그 사양서를 붙이는 견적 만들기는 410 FILE_DELETED', async () => {
      const id = await spec({ ownerId: member.user.id });
      await age(id, '25 hours');
      await run();

      const res = await request(harness.app.getHttpServer())
        .post('/api/v1/quotes')
        .set('Authorization', member.authorization)
        .send({ specFileId: (await fileRow(id)).publicId })
        .expect(410);
      expect((res.body as ErrorBody).error.code).toBe('FILE_DELETED');
    });
  });

  describe('원본 삭제', () => {
    const purge = () => harness.app.get(FilePurge).runOnce();
    // 앞 테스트가 남긴 삭제 행은 이미 지운 것으로 둔다
    beforeEach(() =>
      harness.db.execute(sql`
        UPDATE uploaded_files SET purged_at = now()
         WHERE deleted_at IS NOT NULL AND purged_at IS NULL`),
    );

    it('8·9·11·12·14: 삭제 처리된 파일만 원본을 지우고 purged_at 기록, 키가 없으면 저장소 호출 없이, 출력용 파일은 그대로', async () => {
      const owner = { ownerId: member.user.id };
      const deleted = await file(owner, { deletedAt: new Date() });
      const neverCopied = await file(owner, {
        status: 'UPLOADING',
        storageKey: null,
        deletedAt: new Date(),
      });
      const purgedAt = new Date('2026-01-02T03:04:05.000Z');
      const purged = await file(owner, { deletedAt: purgedAt, purgedAt });
      const live = await file(owner);
      for (const id of [deleted, purged, live])
        storage.put(`files/${id}`, 10, 'model/stl');
      storage.put('analyses/key/attempt/output.stl', 10, null);

      expect(await purge()).toBe(2);

      expect(storage.calls).toEqual([
        { op: 'delete', key: `files/${deleted}` },
      ]);
      expect(
        [...storage.objects.keys()].toSorted((a, b) => a.localeCompare(b)),
      ).toEqual(
        [
          'analyses/key/attempt/output.stl',
          `files/${live}`,
          `files/${purged}`,
        ].toSorted((a, b) => a.localeCompare(b)),
      );
      expect((await fileRow(deleted)).purgedAt).not.toBeNull();
      expect((await fileRow(neverCopied)).purgedAt).not.toBeNull();
      expect((await fileRow(purged)).purgedAt).toEqual(purgedAt);
      expect((await fileRow(live)).purgedAt).toBeNull();
      expect(await purge()).toBe(0);
    });

    it('10: 저장소 장애면 purged_at을 남기지 않고 그 회차를 멈추며, 다음 회차에 삭제 시각 순서대로 다시 지운다', async () => {
      const owner = { ownerId: member.user.id };
      // 나중에 삭제된 파일을 먼저 만든다 → 만든 순서가 아니라 삭제 시각 순서로 지우는지 본다
      const second = await file(owner, {
        deletedAt: new Date(Date.now() - 60_000),
      });
      const first = await file(owner, {
        deletedAt: new Date(Date.now() - 120_000),
      });
      storage.failures.delete = new StorageUnavailableError();

      await expect(purge()).rejects.toBeInstanceOf(StorageUnavailableError);
      expect(storage.calls).toEqual([{ op: 'delete', key: `files/${first}` }]);
      expect((await fileRow(first)).purgedAt).toBeNull();
      expect((await fileRow(second)).purgedAt).toBeNull();

      delete storage.failures.delete;
      storage.calls.length = 0;
      expect(await purge()).toBe(2);
      expect(storage.calls.map((call) => call.key)).toEqual([
        `files/${first}`,
        `files/${second}`,
      ]);
    });

    it('10: 장애가 아닌 오류(권한 등)면 그 파일만 다음 회차로 미루고 뒤 파일은 지운다', async () => {
      const owner = { ownerId: member.user.id };
      const denied = await file(owner, {
        deletedAt: new Date(Date.now() - 120_000),
      });
      const next = await file(owner, {
        deletedAt: new Date(Date.now() - 60_000),
      });
      const logged = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      jest
        .spyOn(storage, 'delete')
        .mockRejectedValueOnce(
          Object.assign(new Error('Access Denied'), { name: 'AccessDenied' }),
        );

      try {
        expect(await purge()).toBe(1);
        expect(logged).toHaveBeenCalledWith(
          expect.stringContaining(`원본 삭제 실패 ${denied}`),
        );
      } finally {
        jest.restoreAllMocks();
      }
      expect((await fileRow(denied)).purgedAt).toBeNull();
      expect((await fileRow(next)).purgedAt).not.toBeNull();
      expect(await purge()).toBe(1);
    });

    it('10: 계속 실패하는 파일이 한 회차 100개를 넘어도 뒤 파일은 다음 회차에 지우고, 한 바퀴 돈 뒤 실패 파일을 다시 본다', async () => {
      const stuck = Array.from({ length: 101 }, () => uuidv7());
      await harness.db.insert(s.uploadedFiles).values(
        stuck.map((id, index) => ({
          id,
          publicId: `fil_stuck${index}`,
          ownerId: member.user.id,
          kind: 'MODEL' as const,
          format: 'STL' as const,
          unit: 'MM' as const,
          uploadKey: `uploads/stuck${index}`,
          storageKey: `files/${id}`,
          // 앞 번호가 먼저 삭제됨 → 같은 시각이 없어 뽑는 순서가 정해진다
          deletedAt: new Date(Date.now() - 200_000 + index),
        })),
      );
      const next = await file(
        { ownerId: member.user.id },
        { deletedAt: new Date(Date.now() - 60_000) },
      );
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const deletes = jest
        .spyOn(storage, 'delete')
        .mockImplementation((key) =>
          key === `files/${next}`
            ? Promise.resolve()
            : Promise.reject(new Error('Access Denied')),
        );

      try {
        expect(await purge()).toBe(0);
        expect(await purge()).toBe(1);
        expect((await fileRow(next)).purgedAt).not.toBeNull();
        // 끝까지 봤으니 실패 파일을 처음부터 다시 본다
        deletes.mockClear();
        expect(await purge()).toBe(0);
        expect(deletes).toHaveBeenCalledWith(`files/${stuck[0]}`);
      } finally {
        jest.restoreAllMocks();
      }
    });

    it('13: 저장소 설정이 없으면 아무것도 하지 않는다', async () => {
      const id = await file(
        { ownerId: member.user.id },
        { deletedAt: new Date() },
      );
      const unconfigured = new FilePurge(
        harness.db,
        harness.app.get(ConfigService),
        { configured: false } as ObjectStorage,
      );

      expect(await unconfigured.runOnce()).toBe(0);
      expect((await fileRow(id)).purgedAt).toBeNull();
    });
  });

  describe('비회원 세션 만료 30일 정리', () => {
    const cleanup = () => harness.app.get(GuestCleanup).purgeExpired();

    it('15·16·17·18·20·21: 파일 삭제 처리·이름 비움, 견적 원문 비움, 멱등성 키 삭제. 29일·다른 세션·회원은 그대로', async () => {
      const old = await session(ago('31 days'));
      const recent = await session(ago('29 days'));
      const owner = { guestSessionId: old };
      const model = await file(owner);
      const deletedAt = new Date('2026-01-02T03:04:05.000Z');
      const rejected = await file(owner, { status: 'INVALID', deletedAt });
      const specFile = await spec(owner);
      const oldQuote = await quote(owner, {
        fileId: model,
        specFileId: specFile,
      });
      const recentFile = await file({ guestSessionId: recent });
      const recentQuote = await quote(
        { guestSessionId: recent },
        { fileId: recentFile },
      );
      const memberFile = await file({ ownerId: member.user.id });
      const memberQuote = await quote(
        { ownerId: member.user.id },
        { fileId: memberFile },
      );
      await idempotencyKey('GUEST', old);
      await idempotencyKey('GUEST', recent);
      await idempotencyKey('USER', member.user.id);
      const before = await texts(memberQuote);

      expect(await cleanup()).toBeGreaterThanOrEqual(1);

      for (const id of [model, specFile])
        expect(await fileRow(id)).toMatchObject({
          deletedAt: expect.any(Date) as Date,
          originalName: null,
          purgedAt: null,
        });
      expect(await fileRow(rejected)).toMatchObject({
        deletedAt,
        originalName: null,
      });
      expect(await texts(oldQuote)).toEqual(cleared);
      const [kept] = await harness.db
        .select()
        .from(s.quotes)
        .where(eq(s.quotes.id, oldQuote));
      expect(kept).toMatchObject({
        status: 'QUOTED',
        specFileId: specFile,
        deletedAt: null,
      });
      const [log] = await harness.db
        .select()
        .from(s.aiCallLogs)
        .where(eq(s.aiCallLogs.quoteId, oldQuote));
      expect(log).toMatchObject({ kind: 'INTERPRET', model: 'qwen' });
      expect((await sessionRow(old))?.purgedAt).not.toBeNull();

      for (const id of [recentFile, memberFile])
        expect(await fileRow(id)).toMatchObject({
          deletedAt: null,
          originalName: 'part.stl',
        });
      expect(await texts(recentQuote)).toEqual(before);
      expect(await texts(memberQuote)).toEqual(before);
      expect((await sessionRow(recent))?.purgedAt).toBeNull();
      const scopes = await keyScopes();
      expect(scopes).not.toContain(old);
      expect(scopes).toEqual(expect.arrayContaining([recent, member.user.id]));
    });

    it('19: 회원 견적 품목·리비전 품목·사양서가 쓰는 비회원 파일은 남긴다', async () => {
      const old = await session(ago('31 days'));
      const owner = { guestSessionId: old };
      const asItem = await file(owner);
      const asRevisionItem = await file(owner);
      const asSpec = await spec(owner);
      const own = await file(owner);
      // 정상 흐름에서는 생길 수 없는 상태를 행으로 직접 만든다 (품목 파일과 견적의 소유자가 다름)
      const memberQuote = await quote(
        { ownerId: member.user.id },
        { fileId: asItem, specFileId: asSpec },
      );
      // 확정 뒤 품목 파일을 바꿔 리비전에만 남은 파일
      await harness.db
        .update(s.quoteRevisionItems)
        .set({ fileId: asRevisionItem })
        .where(eq(s.quoteRevisionItems.quoteId, memberQuote));

      await cleanup();

      for (const id of [asItem, asRevisionItem, asSpec])
        expect(await fileRow(id)).toMatchObject({
          deletedAt: null,
          originalName: expect.any(String) as string,
        });
      expect((await fileRow(own)).deletedAt).not.toBeNull();
    });

    it('묶음(50개)을 넘으면 더 없을 때까지 여러 번 돈다', async () => {
      const ids = Array.from({ length: 51 }, () => uuidv7());
      await harness.db.insert(s.guestSessions).values(
        ids.map((id) => ({
          id,
          tokenHash: sha256Hex(id),
          expiresAt: ago('31 days'),
        })),
      );
      await harness.db.insert(s.uploadedFiles).values(
        ids.map((guestSessionId, index) => ({
          id: uuidv7(),
          publicId: `fil_batch${index}`,
          guestSessionId,
          kind: 'MODEL' as const,
          format: 'STL' as const,
          unit: 'MM' as const,
          originalName: 'part.stl',
          uploadKey: `uploads/batch${index}`,
        })),
      );

      expect(await cleanup()).toBe(51);
      const left = await harness.db.execute(sql`
        SELECT 1 FROM uploaded_files
         WHERE guest_session_id = ANY(${sql.param(ids)}::uuid[]) AND deleted_at IS NULL`);
      expect(left.rows).toHaveLength(0);
    });

    it('22: 정리를 마친 세션은 다음 회차에 다시 훑지 않는다', async () => {
      const old = await session(ago('31 days'));
      const id = await file({ guestSessionId: old });
      await cleanup();
      await harness.db
        .update(s.uploadedFiles)
        .set({ originalName: 'again.stl' })
        .where(eq(s.uploadedFiles.id, id));

      expect(await cleanup()).toBe(0);
      expect((await fileRow(id)).originalName).toBe('again.stl');
    });

    it('23: 세션 행이 잠겨 있으면 건너뛰고 다음 회차에 정리한다', async () => {
      const old = await session(ago('31 days'));
      const id = await file({ guestSessionId: old });

      await harness.db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT 1 FROM guest_sessions WHERE id = ${old} FOR UPDATE`,
        );
        await cleanup();
        expect((await fileRow(id)).deletedAt).toBeNull();
      });

      expect(await cleanup()).toBe(1);
      expect((await fileRow(id)).deletedAt).not.toBeNull();
    });
  });

  describe('만료된 빈 세션 삭제', () => {
    const deleteEmpty = () => harness.app.get(GuestCleanup).deleteEmpty();

    it('24·25·26: 파일·견적 행이 하나도 없는 만료 세션만 지우고, 삭제된 행만 남은 세션·만료 전 세션은 남긴다', async () => {
      const empty = await session(ago('1 minute'));
      const deletedFileOnly = await session(ago('1 minute'));
      await file(
        { guestSessionId: deletedFileOnly },
        { deletedAt: new Date() },
      );
      const discardedQuoteOnly = await session(ago('1 minute'));
      await quote({ guestSessionId: discardedQuoteOnly }, { deleted: true });
      const live = await session(later('1 minute'));
      await harness.db
        .update(s.guestSessions)
        .set({ closedAt: new Date() })
        .where(eq(s.guestSessions.id, live));

      expect(await deleteEmpty()).toBeGreaterThanOrEqual(1);

      expect(await sessionRow(empty)).toBeUndefined();
      for (const id of [deletedFileOnly, discardedQuoteOnly, live])
        expect(await sessionRow(id)).toBeDefined();
    });

    it('묶음(50개)을 넘는 빈 세션도 모두 지운다', async () => {
      const ids = Array.from({ length: 51 }, () => uuidv7());
      await harness.db.insert(s.guestSessions).values(
        ids.map((id) => ({
          id,
          tokenHash: sha256Hex(id),
          expiresAt: ago('1 minute'),
        })),
      );

      expect(await deleteEmpty()).toBeGreaterThanOrEqual(51);
      const left = await harness.db.execute(sql`
        SELECT 1 FROM guest_sessions WHERE id = ANY(${sql.param(ids)}::uuid[])`);
      expect(left.rows).toHaveLength(0);
    });

    it('27: 업로드 URL 발급처럼 세션 행을 잡고 파일을 만드는 중이면 건너뛰고, 파일이 생기면 남긴다', async () => {
      const id = await session(ago('1 minute'));

      await harness.db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT 1 FROM guest_sessions WHERE id = ${id} FOR UPDATE`,
        );
        await deleteEmpty();
        const fileId = randomUUID();
        await tx.insert(s.uploadedFiles).values({
          id: fileId,
          publicId: `fil_${fileId.slice(0, 18)}`,
          guestSessionId: id,
          kind: 'MODEL',
          format: 'STL',
          unit: 'MM',
          uploadKey: `uploads/${fileId}`,
        });
      });

      await deleteEmpty();
      expect(await sessionRow(id)).toBeDefined();
    });
  });
});
