import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env';
import type { Db } from '../db/drizzle.module';
import type { ObjectStorage } from '../storage/object-storage';
import { OrphanObjectCleanup } from './orphan-object-cleanup';

function job(env: Partial<Env>) {
  const list = jest.fn().mockResolvedValue({ objects: [], next: null });
  const config = { get: (key: keyof Env) => env[key] };
  const storage = { configured: true, list } as unknown as ObjectStorage;
  const cleanup = new OrphanObjectCleanup(
    {} as Db,
    config as unknown as ConfigService<Env, true>,
    storage,
  );
  return { cleanup, list };
}

describe('OrphanObjectCleanup 켜기', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it.each([
    ['꺼짐(기본)', 0, { NODE_ENV: 'production', STORAGE_ORPHAN_CLEANUP: '0' }],
    ['시험 환경', 0, { NODE_ENV: 'test', STORAGE_ORPHAN_CLEANUP: '1' }],
    ['켜짐', 2, { NODE_ENV: 'production', STORAGE_ORPHAN_CLEANUP: '1' }],
  ] as const)('%s: 10분 뒤 목록 조회 %i번', async (_, calls, env) => {
    const { cleanup, list } = job(env);
    cleanup.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    expect(list).toHaveBeenCalledTimes(calls);
    if (calls)
      expect(list.mock.calls).toEqual([
        ['files/', null],
        ['analyses/', null],
      ]);
    await cleanup.onModuleDestroy();
  });
});
