import { Test } from '@nestjs/testing';
import { HealthController } from './health.controller';
import { DRIZZLE } from '../db/drizzle.module';

async function build(execute: () => Promise<unknown>) {
  const moduleRef = await Test.createTestingModule({
    controllers: [HealthController],
    providers: [{ provide: DRIZZLE, useValue: { execute } }],
  }).compile();
  return moduleRef.get(HealthController);
}

describe('HealthController', () => {
  it('DB 조회가 되면 ok', async () => {
    const controller = await build(() => Promise.resolve([{ '?column?': 1 }]));
    await expect(controller.report()).resolves.toEqual({
      status: 'ok',
      checks: { db: 'ok' },
    });
  });

  it('DB 조회가 실패하면 degraded', async () => {
    const controller = await build(() =>
      Promise.reject(new Error('connection refused')),
    );
    await expect(controller.report()).resolves.toEqual({
      status: 'degraded',
      checks: { db: 'error' },
    });
  });
});
