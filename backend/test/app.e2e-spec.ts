import { INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import type { Pool, PoolClient } from 'pg';
import { App } from 'supertest/types';
import request from 'supertest';
import type { ErrorBody } from '../src/common/api-error';
import { DRIZZLE, PG_POOL, type Db } from '../src/db/drizzle.module';

/**
 * 실제 PostgreSQL이 필요하다 (infra/docker-compose.yml).
 * DATABASE_URL이 없으면 건너뛴다. AppModule은 import 시점에 환경변수를 검증하므로 안에서 불러온다(jest CJS라 require).
 */
const hasDb = Boolean(process.env.DATABASE_URL);
const describeIfDb = hasDb ? describe : describe.skip;

describeIfDb('GET /api/v1/health (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { AppModule } =
      require('../src/app.module.js') as typeof import('../src/app.module.js');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('DB가 살아 있으면 200 + status ok (저장소는 .env에 설정이 있을 때만 확인)', () => {
    const storage = process.env.STORAGE_ENDPOINT ? 'ok' : 'not_configured';
    return request(app.getHttpServer())
      .get('/api/v1/health')
      .expect(200)
      .expect({ status: 'ok', checks: { db: 'ok', storage } });
  });

  it('깨진 JSON은 400, 너무 큰 본문은 413 (둘 다 공통 에러 형식)', async () => {
    const server = app.getHttpServer();
    await request(server)
      .post('/api/v1/health')
      .set('Content-Type', 'application/json')
      .send('{bad')
      .expect(400)
      .expect((res) =>
        expect((res.body as ErrorBody).error.code).toBe('VALIDATION_FAILED'),
      );
    await request(server)
      .post('/api/v1/health')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ a: 'x'.repeat(200_000) }))
      .expect(413)
      .expect((res) =>
        expect((res.body as ErrorBody).error.code).toBe('VALIDATION_FAILED'),
      );
  });

  it('쉬던 연결·막 빌린 연결·트랜잭션 중인 연결이 DB에서 끊겨도 서버는 살아 있고, 끊긴 연결은 반납돼 다음 요청은 다른 연결로 성공', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const pool = app.get<Pool>(PG_POOL);
    const db = app.get<Db>(DRIZZLE);
    // connect의 콜백 오버로드 대신 Promise 쪽 타입으로 본다
    const connect = jest.spyOn(pool, 'connect') as unknown as jest.SpyInstance<
      Promise<PoolClient>,
      []
    >;
    const released = new Set<PoolClient>();
    const onRelease = (_: Error, client: PoolClient) => released.add(client);
    pool.on('release', onRelease);
    const pidOf = async (client: PoolClient) =>
      (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))
        .rows[0]!.pid;
    // 끊을 연결과 다른 연결로 끊는다
    const killer = await pool.connect();
    /** 마지막 요청이 다시 쓰면 안 되는 연결들 */
    const usedPids = [await pidOf(killer)];
    const lost = () =>
      warn.mock.calls.filter(([m]) => String(m).startsWith('DB 연결 끊김'))
        .length;
    const kill = async (pid: number) => {
      usedPids.push(pid);
      const before = lost();
      await killer.query('SELECT pg_terminate_backend($1)', [pid]);
      for (let i = 0; i < 100 && lost() === before; i++) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return lost() > before;
    };
    try {
      const idle = await pool.connect();
      const idlePid = await pidOf(idle);
      idle.release();
      expect(await kill(idlePid)).toBe(true);

      // 풀이 끊긴 줄 모르고 내준 연결이면 BEGIN부터 실패한다. 풀 크기보다 많이 되풀이해도 연결이 새면 안 된다
      for (let i = 0; i <= (pool.options.max ?? 10); i++) {
        const broken = await pool.connect();
        expect(await kill(await pidOf(broken))).toBe(true);
        connect.mockResolvedValueOnce(broken);
        await expect(db.transaction(() => Promise.resolve())).rejects.toThrow();
        expect(released.has(broken)).toBe(true);
      }

      // complete가 저장소를 기다리는 동안처럼 트랜잭션이 연결을 쥐고 있을 때
      let killedInTx = false;
      await expect(
        db.transaction(async (tx) => {
          const r = await tx.execute<{ pid: number }>(
            sql`SELECT pg_backend_pid() AS pid`,
          );
          killedInTx = await kill(r.rows[0]!.pid);
          await tx.execute(sql`SELECT 1`);
        }),
      ).rejects.toThrow();
      expect(killedInTx).toBe(true);
    } finally {
      killer.release(true); // 정상 연결도 버려 아래 요청이 다시 쓰지 못하게
      connect.mockRestore();
      pool.off('release', onRelease);
      warn.mockRestore();
    }
    // 끊긴 연결은 매번 다른 PID였다(풀 크기보다 많으니 새 연결도 열렸다)
    expect(new Set(usedPids).size).toBe(usedPids.length);
    const next = await db.transaction(
      async (tx) =>
        (await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`))
          .rows[0]!.pid,
    );
    expect(usedPids).not.toContain(next);
    await request(app.getHttpServer()).get('/api/v1/health').expect(200);
  });

  it('없는 경로는 공통 에러 형식의 404', () => {
    return request(app.getHttpServer())
      .get('/api/v1/no-such-path')
      .expect(404)
      .expect({
        error: { code: 'NOT_FOUND', message: '찾을 수 없습니다', details: {} },
      });
  });
});
