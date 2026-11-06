import { randomBytes, randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { sha256Hex } from '../src/auth/auth-crypto';
import { uuidv7 } from '../src/common/uuid';
import type { Env } from '../src/config/env';
import * as s from '../src/db/schema';
import { OrphanObjectCleanup } from '../src/files/orphan-object-cleanup';
import { StorageUnavailableError } from '../src/storage/object-storage';
import { FakeObjectStorage } from './support/fake-object-storage';
import { createLocalTestDatabase } from './support/local-test-database';

/**
 * -264 동작표: 고아 객체 정리 (docs/erd.md 3.14).
 * 타이머 대신 runOnce를 직접 부르고, 객체의 수정 시각을 과거로 옮겨 하루를 흉내 낸다. 켜고 끄는 설정은 단위 시험이 본다
 */
const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;
const DAY = 24 * 60 * 60_000;

describeIfDb('고아 객체 정리 (e2e)', () => {
  const storage = new FakeObjectStorage();
  let context: Awaited<ReturnType<typeof createLocalTestDatabase>>;
  let cleanup: OrphanObjectCleanup;
  let guestSessionId: string;

  beforeAll(async () => {
    context = await createLocalTestDatabase();
    // 설정은 타이머를 켤 때만 읽는다
    cleanup = new OrphanObjectCleanup(
      context.db,
      {} as ConfigService<Env, true>,
      storage,
    );
    const [session] = await context.db
      .insert(s.guestSessions)
      .values({
        id: uuidv7(),
        tokenHash: sha256Hex(randomBytes(32).toString('base64url')),
        expiresAt: new Date(Date.now() + DAY),
      })
      .returning();
    guestSessionId = session!.id;
  }, 60_000);
  afterAll(() => context?.dispose());
  beforeEach(() => storage.reset());
  afterEach(() => jest.restoreAllMocks());

  /** ageMs 전에 만든 저장소 객체 */
  function object(key: string, ageMs = 2 * DAY) {
    storage.put(key, 1, null);
    storage.objects.get(key)!.modifiedAt = new Date(Date.now() - ageMs);
    return key;
  }

  async function fileRow(storageKey: string, deleted = false) {
    const id = randomUUID();
    await context.db.insert(s.uploadedFiles).values({
      id,
      publicId: `fil_${id.slice(0, 18)}`,
      guestSessionId,
      kind: 'MODEL',
      format: 'STL',
      unit: 'MM',
      status: 'UPLOADED',
      originalName: 'part.stl',
      uploadKey: `uploads/${id}`,
      storageKey,
      ...(deleted ? { deletedAt: new Date() } : {}),
    });
  }

  async function analysisRow(
    outputStorageKey: string,
    previewStorageKey: string,
  ) {
    await context.db.insert(s.meshAnalyses).values({
      id: randomUUID(),
      analysisKey: randomUUID(),
      analyzerVersion: 'orphan-test',
      settingsHash: 'orphan-test',
      unit: 'INCH',
      measuredTarget: 'REPAIRED',
      repairStatus: 'SUCCEEDED',
      outputStorageKey,
      previewStorageKey,
    });
  }

  const remaining = () =>
    [...storage.objects.keys()].sort((a, b) => a.localeCompare(b));

  it('1일 지난 files/·analyses/ 객체 중 DB에 기록되지 않은 것만 지운다', async () => {
    const id = randomUUID();
    const orphans = [
      object(`files/${id}-rolled-back.stl`),
      object(`analyses/${id}/lost-attempt/output.stl`),
    ];
    const kept = [
      object(`files/${id}-live.stl`),
      object(`files/${id}-deleted.stl`), // 삭제 표시만 된 파일: 원본은 FilePurge가 지운다
      object(`analyses/${id}/won/output.stl`),
      object(`analyses/${id}/won/preview.stl`),
      object(`files/${id}-fresh.stl`, DAY - 60_000), // 아직 커밋 전일 수 있다
      object(`uploads/${id}.stl`), // 버킷 수명 규칙 몫
      object(`model-jobs/${id}/attempt/result.stl`), // 175 후속 정책 몫
    ];
    await fileRow(`files/${id}-live.stl`);
    await fileRow(`files/${id}-deleted.stl`, true);
    await analysisRow(
      `analyses/${id}/won/output.stl`,
      `analyses/${id}/won/preview.stl`,
    );

    await expect(cleanup.runOnce()).resolves.toBe(2);
    expect(remaining()).toEqual(kept.toSorted((a, b) => a.localeCompare(b)));
    expect(
      storage.calls
        .filter((c) => c.op === 'delete')
        .map((c) => c.key)
        .sort((a, b) => a.localeCompare(b)),
    ).toEqual(orphans.toSorted((a, b) => a.localeCompare(b)));
  });

  it('1000개가 넘어도 쪽을 넘기며 끝까지 본다', async () => {
    const id = randomUUID();
    for (let i = 0; i < 1001; i++)
      object(`files/${id}-${String(i).padStart(4, '0')}.stl`);
    const live = object(`files/${id}-9999-live.stl`); // 둘째 쪽에 있는 기록된 객체
    await fileRow(live);

    await expect(cleanup.runOnce()).resolves.toBe(1001);
    expect(remaining()).toEqual([live]);
    expect(
      storage.calls.filter((c) => c.op === 'list').map((c) => c.key),
    ).toEqual(['files/', 'files/', 'analyses/']);
  });

  it('삭제 오류는 그 객체만 건너뛰고 다음 회차에 다시 본다', async () => {
    const id = randomUUID();
    object(`files/${id}-a.stl`);
    object(`files/${id}-b.stl`);
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const remove = storage.delete.bind(storage);
    // 대조 결과의 순서는 정해져 있지 않다 → 처음 지우려는 키를 실패시키고 그 키를 기억한다
    const failed: string[] = [];
    jest
      .spyOn(storage, 'delete')
      .mockImplementationOnce((key) => {
        failed.push(key);
        return Promise.reject(
          Object.assign(new Error('x'), { name: 'AccessDenied' }),
        );
      })
      .mockImplementation(remove);

    await expect(cleanup.runOnce()).resolves.toBe(1);
    expect(failed).toHaveLength(1);
    expect(remaining()).toEqual(failed);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining(`고아 객체 삭제 실패 ${failed[0]}`),
    );
    await expect(cleanup.runOnce()).resolves.toBe(1);
    expect(remaining()).toEqual([]);
  });

  it('저장소 장애면 그 회차를 멈춘다', async () => {
    const id = randomUUID();
    object(`files/${id}-a.stl`);
    object(`files/${id}-b.stl`);
    storage.failures.delete = new StorageUnavailableError();

    await expect(cleanup.runOnce()).rejects.toBeInstanceOf(
      StorageUnavailableError,
    );
    expect(storage.calls.filter((c) => c.op === 'delete')).toHaveLength(1);
    expect(storage.objects.size).toBe(2);
  });
});
