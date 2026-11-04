import { Test } from '@nestjs/testing';
import { HealthController } from './health.controller';
import { DRIZZLE } from '../db/drizzle.module';
import { ObjectStorage } from '../storage/object-storage';

const dbOk = () => Promise.resolve([{ '?column?': 1 }]);
const storageOk = { configured: true, ping: () => Promise.resolve() };

async function build(
  execute: () => Promise<unknown>,
  storage: { configured: boolean; ping?: () => Promise<void> } = storageOk,
) {
  const moduleRef = await Test.createTestingModule({
    controllers: [HealthController],
    providers: [
      { provide: DRIZZLE, useValue: { execute } },
      { provide: ObjectStorage, useValue: storage },
    ],
  }).compile();
  return moduleRef.get(HealthController);
}

describe('HealthController', () => {
  it('DB·저장소가 되면 ok', async () => {
    const controller = await build(dbOk);
    await expect(controller.report()).resolves.toEqual({
      status: 'ok',
      checks: { db: 'ok', storage: 'ok' },
    });
  });

  it('DB 조회가 실패하면 degraded', async () => {
    const controller = await build(() =>
      Promise.reject(new Error('connection refused')),
    );
    await expect(controller.report()).resolves.toEqual({
      status: 'degraded',
      checks: { db: 'error', storage: 'ok' },
    });
  });

  it('저장소가 실패하면 degraded', async () => {
    const controller = await build(dbOk, {
      configured: true,
      ping: () => Promise.reject(new Error('connect ECONNREFUSED')),
    });
    await expect(controller.report()).resolves.toEqual({
      status: 'degraded',
      checks: { db: 'ok', storage: 'error' },
    });
  });

  it('저장소 설정이 없으면 not_configured이고 상태는 ok', async () => {
    const controller = await build(dbOk, { configured: false });
    await expect(controller.report()).resolves.toEqual({
      status: 'ok',
      checks: { db: 'ok', storage: 'not_configured' },
    });
  });
});
