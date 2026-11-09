import { randomUUID } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { ApiError } from '../src/common/api-error';
import {
  IdempotencyService,
  type IdempotentRequest,
  type Tx,
} from '../src/common/idempotency.service';
import type { Db } from '../src/db/drizzle.module';
import * as schema from '../src/db/schema';

/**
 * docs/erd.md 7.3 멱등성 키를 실제 PostgreSQL에서 확인한다.
 * 서비스가 트랜잭션을 직접 커밋하므로 테스트용 효과 테이블을 만들고 끝에 지운다.
 */
const hasDb = Boolean(process.env.DATABASE_URL);
const describeIfDb = hasDb ? describe : describe.skip;

describeIfDb('멱등성 키 (ERD 7.3)', () => {
  let pool: Pool;
  let db: Db;
  let idem: IdempotencyService;
  const scopeId = randomUUID();
  const defaultBody = { a: 1 };

  const request = (
    key: string,
    body: unknown = defaultBody,
  ): IdempotentRequest => ({
    scope: { type: 'USER', id: scopeId },
    key,
    required: true,
    method: 'POST',
    path: '/api/v1/test',
    body,
  });
  // 업무: 효과 테이블에 한 줄 쓰고 201
  const work = (key: string) => async (tx: Tx) => {
    await tx.execute(sql`INSERT INTO idem_test_effects (key) VALUES (${key})`);
    return { status: 201, body: { ok: key } };
  };
  const effects = async (key: string) => {
    const { rows } = await pool.query<{ n: string }>(
      'SELECT count(*) AS n FROM idem_test_effects WHERE key = $1',
      [key],
    );
    return Number(rows[0]?.n);
  };
  // 키 행이 커밋될 때까지 기다린다 (고정 대기 대신)
  const keyClaimed = async (key: string) => {
    for (let i = 0; i < 100; i++) {
      const { rowCount } = await pool.query(
        'SELECT 1 FROM idempotency_keys WHERE scope_id = $1 AND key = $2',
        [scopeId, key],
      );
      if (rowCount) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`키 ${key}가 잡히지 않음`);
  };
  const errorCode = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (err) {
      return (err as ApiError).code;
    }
    return 'NO_ERROR';
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    db = drizzle(pool, { schema, casing: 'snake_case' });
    idem = new IdempotencyService(db);
    await pool.query(
      'CREATE TABLE IF NOT EXISTS idem_test_effects (key text NOT NULL)',
    );
  });

  afterAll(async () => {
    await db
      .delete(schema.idempotencyKeys)
      .where(eq(schema.idempotencyKeys.scopeId, scopeId));
    await pool.query('DROP TABLE IF EXISTS idem_test_effects');
    await pool.end();
  });

  it('같은 키·같은 본문은 처음 응답을 돌려주고 업무를 다시 하지 않는다', async () => {
    const first = await idem.execute(request('k1'), work('k1'));
    const second = await idem.execute(request('k1'), work('k1'));
    expect(first).toEqual({ status: 201, body: { ok: 'k1' }, replayed: false });
    expect(second).toEqual({ status: 201, body: { ok: 'k1' }, replayed: true });
    expect(await effects('k1')).toBe(1);
  });

  it('같은 키·다른 본문은 409 IDEMPOTENCY_KEY_REUSED', async () => {
    await idem.execute(request('k2'), work('k2'));
    expect(
      await errorCode(idem.execute(request('k2', { a: 2 }), work('k2'))),
    ).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('필수인데 키가 없으면 400 IDEMPOTENCY_KEY_REQUIRED', async () => {
    expect(
      await errorCode(
        idem.execute({ ...request('x'), key: undefined }, work('x')),
      ),
    ).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('키가 있든 없든(선택) 업무 트랜잭션에만 30초 문장·대기 제한이 걸린다', async () => {
    const timeout = async (tx: Tx) => {
      const { rows } = await tx.execute<{ s: string; i: string }>(
        sql`SELECT current_setting('statement_timeout') AS s, current_setting('idle_in_transaction_session_timeout') AS i`,
      );
      return { status: 200, body: rows[0] };
    };
    const withKey = await idem.execute(request('k-timeout'), timeout);
    const noKey = await idem.execute(
      { ...request('x'), key: undefined, required: false },
      timeout,
    );
    expect([withKey.body, noKey.body]).toEqual([
      { s: '30s', i: '30s' },
      { s: '30s', i: '30s' },
    ]);
    // 트랜잭션이 끝나면 연결의 원래 값으로 돌아간다 (풀의 다른 요청에 새지 않게)
    const { rows } = await db.execute<{ s: string }>(
      sql`SELECT current_setting('statement_timeout') AS s`,
    );
    expect(rows[0]?.s).not.toBe('30s');
  });

  it('처리 중인 같은 키는 409 IDEMPOTENCY_KEY_IN_PROGRESS', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = idem.execute(request('k3'), async (tx) => {
      await gate;
      return work('k3')(tx);
    });
    await keyClaimed('k3'); // 첫 요청이 키를 잡을 때까지
    expect(await errorCode(idem.execute(request('k3'), work('k3')))).toBe(
      'IDEMPOTENCY_KEY_IN_PROGRESS',
    );
    release();
    await slow;
    expect(await effects('k3')).toBe(1);
  });

  it('상태에 따른 실패는 저장하지 않고 키를 놓아 준다 → 재시도하면 다시 처리', async () => {
    const conflict = idem.execute(request('k4'), () =>
      Promise.reject(
        new ApiError(
          HttpStatus.CONFLICT,
          'QUOTE_NOT_PURCHASABLE',
          '구매할 수 없음',
        ),
      ),
    );
    expect(await errorCode(conflict)).toBe('QUOTE_NOT_PURCHASABLE');
    const retry = await idem.execute(request('k4'), work('k4'));
    expect(retry.replayed).toBe(false);
    expect(await effects('k4')).toBe(1);
  });

  it('형식 오류(replayable)는 저장해 같은 응답을 다시 돌려준다', async () => {
    const invalid = () =>
      Promise.reject(
        new ApiError(
          HttpStatus.BAD_REQUEST,
          'VALIDATION_FAILED',
          '형식 오류',
          {},
          true,
        ),
      );
    expect(await errorCode(idem.execute(request('k5'), invalid))).toBe(
      'VALIDATION_FAILED',
    );
    const replay = await idem.execute(request('k5'), work('k5'));
    expect(replay.status).toBe(400);
    expect(replay.replayed).toBe(true);
    expect(await effects('k5')).toBe(0);
  });

  it('점유가 만료된 키는 넘겨받고, 키를 빼앗긴 요청의 업무는 롤백된다', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const stuck = idem.execute(request('k6'), async (tx) => {
      await tx.execute(
        sql`INSERT INTO idem_test_effects (key) VALUES ('k6-old')`,
      );
      await gate; // 멈춘 요청
      return { status: 201, body: { ok: 'old' } };
    });
    await keyClaimed('k6');
    await pool.query(
      "UPDATE idempotency_keys SET locked_until = now() - interval '1 second' WHERE scope_id = $1 AND key = 'k6'",
      [scopeId],
    );
    const taken = await idem.execute(request('k6'), work('k6'));
    expect(taken.replayed).toBe(false);
    release();
    expect(await errorCode(stuck)).toBe('IDEMPOTENCY_KEY_IN_PROGRESS');
    expect(await effects('k6-old')).toBe(0);
    expect(await effects('k6')).toBe(1);
  });
});
