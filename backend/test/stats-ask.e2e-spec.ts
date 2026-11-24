import { randomBytes } from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import { Client, Pool } from 'pg';
import request from 'supertest';
import * as s from '../src/db/schema';
import { writePolicySnapshot } from '../src/db/seed/import-policy';
import {
  QwenStatsSqlModel,
  StatsSqlModel,
  statsAskUnavailable,
  type StatsSqlAnswer,
} from '../src/stats/stats-ask.model';
import { StatsQueryRunner } from '../src/stats/stats-query.runner';
import { statsAskResponseSchema } from '../src/stats/stats.schema';
import {
  createOrderAuthHarness,
  registerAndLogin,
} from './support/order-auth.fixture';
import { samplePricingPolicy } from './support/pricing-policy.sample';
import { quoteFixture } from './support/quote-calculation.fixture';

/** S15P31D110-197 자연어 통계 조회. 모델은 가짜로 SQL을 돌려주고, 권한·시간·행 제한은 실제 PostgreSQL이 지킨다 */
const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;
let harness: Awaited<ReturnType<typeof createOrderAuthHarness>>;
let admin: Pool;
let operator: Awaited<ReturnType<typeof registerAndLogin>>;
const login = `stats_login_${randomBytes(6).toString('hex')}`;
const password = randomBytes(18).toString('hex');
// 읽기 역할 멤버지만 권한이 넓은 잘못된 계정 (설정 검사용)
const wide = `stats_wide_${randomBytes(6).toString('hex')}`;
const appUser = decodeURIComponent(
  new URL(process.env.DATABASE_URL ?? 'postgres://x@localhost/x').username,
);
const generate = jest.fn<
  Promise<StatsSqlAnswer>,
  [string, string, AbortSignal]
>();
class FakeModel extends StatsSqlModel {
  generate = generate;
}
const answer = (sql: string | null, unsupportedReason: string | null = null) =>
  generate.mockResolvedValue({
    sql,
    unsupportedReason,
    rawOutput: JSON.stringify({ sql, unsupportedReason }),
    model: 'fake-stats',
  });
const ask = (question: unknown, authorization = operator.authorization) =>
  request(harness.app.getHttpServer())
    .post('/api/v1/admin/stats/ask')
    .set('Authorization', authorization)
    .send({ question });
const error = (body: unknown, code: string, details?: object) =>
  expect(body).toMatchObject({
    error: { code, ...(details ? { details } : {}) },
  });
/** 시험 DB에 같은 계정으로 접속하는 주소 (계정만 바꿈) */
const asUser = (user: string, secret: string) => {
  const url = new URL(process.env.DATABASE_URL!); // NOSONAR 단언을 빼면 tsc 오류(strictNullChecks)
  url.username = user;
  url.password = secret;
  return url.toString();
};

describeIfDb('197 자연어 통계 조회', () => {
  beforeAll(async () => {
    admin = new Pool({ connectionString: process.env.DATABASE_URL });
    // 읽기 전용 로그인은 운영자가 만드는 계정과 같게: 로그인만 되고 orinu_stats_reader 멤버
    await admin.query(`CREATE ROLE ${login} LOGIN PASSWORD '${password}'`);
    await admin.query(
      `CREATE ROLE ${wide} LOGIN CREATEDB PASSWORD '${password}'`,
    );
    harness = await createOrderAuthHarness((builder) =>
      builder
        .overrideProvider(StatsSqlModel)
        .useValue(new FakeModel())
        .overrideProvider(StatsQueryRunner)
        .useValue(new StatsQueryRunner(asUser(login, password), appUser)),
    );
    await admin.query(`GRANT orinu_stats_reader TO ${login}, ${wide}`);
    await harness.db.transaction((tx) =>
      writePolicySnapshot(tx, samplePricingPolicy, {}),
    );
    operator = await registerAndLogin(harness, 'OPERATOR');
  }, 30000);
  afterAll(async () => {
    await harness?.close();
    await admin.query(`DROP ROLE IF EXISTS ${login}, ${wide}`);
    await admin.end();
  });
  beforeEach(async () => {
    await harness.db.delete(s.rateLimitCounters);
    generate.mockReset();
  });

  it('운영자·관리자는 SQL 결과를 표로 받고, 모든 호출이 마스킹된 질문과 함께 기록된다', async () => {
    answer('SELECT count(*) AS orders, 1.5::numeric AS rate FROM stats.orders');
    const staff = await registerAndLogin(harness, 'ADMIN');
    for (const authorization of [operator.authorization, staff.authorization]) {
      const body = statsAskResponseSchema.parse(
        (
          await ask('이번 달 주문 수 kim@example.com', authorization).expect(
            200,
          )
        ).body,
      );
      expect(body).toEqual({
        question: '이번 달 주문 수 kim@example.com',
        sql: 'SELECT count(*) AS orders, 1.5::numeric AS rate FROM stats.orders',
        columns: ['orders', 'rate'],
        rows: [[0, 1.5]],
        truncated: false,
      });
    }
    expect(generate).toHaveBeenLastCalledWith(
      '이번 달 주문 수 kim@example.com',
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      expect.any(AbortSignal),
    );
    const [log] = await harness.db
      .select()
      .from(s.aiCallLogs)
      .where(eq(s.aiCallLogs.kind, 'STATS_ASK'))
      .orderBy(desc(s.aiCallLogs.createdAt))
      .limit(1);
    expect(log).toMatchObject({
      quoteId: null,
      model: 'fake-stats',
      promptVersion: 'stats-ask-r1',
      schemaValid: true,
      error: null,
      result: { rowCount: 1, truncated: false },
    });
    expect(log?.inputText).not.toContain('kim@example.com');
  });

  it('로그인 안 하면 401, 고객은 403', async () => {
    await request(harness.app.getHttpServer())
      .post('/api/v1/admin/stats/ask')
      .send({ question: '주문 수' })
      .expect(401);
    const customer = await registerAndLogin(harness);
    await ask('주문 수', customer.authorization).expect(403);
    expect(generate).not.toHaveBeenCalled();
  });

  it.each([[''], ['   '], ['가'.repeat(501)], [3]])(
    '질문 형식 오류(%j)는 모델을 부르지 않고 400',
    async (question) => {
      error((await ask(question).expect(400)).body, 'VALIDATION_FAILED');
      expect(generate).not.toHaveBeenCalled();
    },
  );

  it('사용자별 1분 10번을 넘으면 429', async () => {
    answer('SELECT 1 AS n');
    for (let i = 0; i < 10; i++) await ask('하나').expect(200);
    error((await ask('하나').expect(429)).body, 'RATE_LIMITED');
  });

  it.each(['NOT_CONFIGURED', 'MODEL_FAILED', 'MODEL_TIMEOUT'])(
    '모델 %s는 503으로 알리고 오류를 기록한다',
    async (reason) => {
      generate.mockRejectedValue(statsAskUnavailable(reason));
      error((await ask('주문 수').expect(503)).body, 'STATS_ASK_UNAVAILABLE', {
        reason,
      });
      const [log] = await harness.db
        .select()
        .from(s.aiCallLogs)
        .where(eq(s.aiCallLogs.kind, 'STATS_ASK'))
        .orderBy(desc(s.aiCallLogs.createdAt))
        .limit(1);
      expect(log).toMatchObject({
        error: 'STATS_ASK_UNAVAILABLE',
        schemaValid: false,
      });
    },
  );

  it('모델을 켜지 않았으면 Qwen 공급자는 부르지 않고 NOT_CONFIGURED', async () => {
    await expect(
      new QwenStatsSqlModel({ enabled: false, model: 'qwen' }).generate(
        '주문 수',
        '2026-11-06',
        AbortSignal.timeout(1000),
      ),
    ).rejects.toMatchObject({
      status: 503,
      details: { reason: 'NOT_CONFIGURED' },
    });
  });

  it('모델이 답할 수 없다고 하면 422와 그 이유', async () => {
    answer(null, '고객 개인정보는 통계로 볼 수 없어요');
    error(
      (await ask('고객 이메일 목록').expect(422)).body,
      'STATS_QUESTION_UNSUPPORTED',
      { reason: '고객 개인정보는 통계로 볼 수 없어요' },
    );
  });

  it.each([
    ['DELETE FROM stats.orders', 'NOT_SELECT'],
    ['SELECT 1; SELECT 2', 'MULTIPLE_OR_COMMENT'],
    ['SELECT 1 -- 주석', 'MULTIPLE_OR_COMMENT'],
  ])('실행 전에 거른다: %s → %s', async (sql, reason) => {
    answer(sql);
    error((await ask('질문').expect(422)).body, 'STATS_QUERY_REJECTED', {
      reason,
    });
  });

  it.each([
    'SELECT email FROM users',
    'SELECT count(*) AS n FROM public.orders',
    `SELECT set_config('role', '${appUser}', true) AS r, query_to_xml('select count(*) from users', true, false, '') AS x`,
    `SELECT set_config('session_authorization', '${appUser}', true) AS r`,
    `SELECT query_to_xml('select email from users', true, false, '') AS x`,
  ])('뷰 밖 데이터·역할 되돌리기는 DB가 거절한다: %s', async (sql) => {
    answer(sql);
    error((await ask('질문').expect(422)).body, 'STATS_QUERY_FAILED', {
      reason: 'PERMISSION',
    });
  });

  it('3초를 넘는 조회는 끊고 422 TIMEOUT', async () => {
    answer('SELECT pg_sleep(5) AS slept');
    error((await ask('느린 질문').expect(422)).body, 'STATS_QUERY_FAILED', {
      reason: 'TIMEOUT',
    });
  }, 15000);

  it('행 하나가 64KB를 넘으면 Node로 보내기 전에 DB가 끊고 422 TOO_LARGE, 그 아래는 그대로', async () => {
    answer("SELECT repeat('x', 100000) AS big");
    error((await ask('큰 칸').expect(422)).body, 'STATS_QUERY_FAILED', {
      reason: 'TOO_LARGE',
    });
    answer("SELECT repeat('x', 60000) AS fits");
    const body = statsAskResponseSchema.parse(
      (await ask('작은 칸').expect(200)).body,
    );
    expect(String(body.rows[0]?.[0])).toHaveLength(60000);
  });

  it('감싼 괄호를 닫고 UNION으로 크기 검사를 피하려는 SQL은 실행 전에 거절한다', async () => {
    answer(
      "SELECT repeat('x', 100000) AS a) AS q UNION ALL SELECT * FROM (SELECT 'y' AS a",
    );
    error((await ask('우회').expect(422)).body, 'STATS_QUERY_REJECTED', {
      reason: 'UNBALANCED',
    });
  });

  it('200행을 넘으면 200행에서 자르고 truncated', async () => {
    answer('SELECT g FROM generate_series(1, 300) AS g');
    const body = statsAskResponseSchema.parse(
      (await ask('많은 행').expect(200)).body,
    );
    expect(body.rows).toHaveLength(200);
    expect(body.rows[199]).toEqual([200]);
    expect(body.truncated).toBe(true);
  });

  it.each([
    'SELECT nope FROM stats.orders',
    'SELECT 9007199254740993::bigint AS big', // 정밀도를 잃는 숫자
  ])('잘못된 SQL·안전하지 않은 숫자는 422 INVALID: %s', async (sql) => {
    answer(sql);
    error((await ask('질문').expect(422)).body, 'STATS_QUERY_FAILED', {
      reason: 'INVALID',
    });
  });

  it('읽기 계정은 네 뷰를 모두 읽고, 견적 뷰에는 고객이 쓴 글·소유자 id가 없다', async () => {
    await quoteFixture(harness);
    answer('SELECT * FROM stats.quotes');
    const quotes = statsAskResponseSchema.parse(
      (await ask('견적').expect(200)).body,
    );
    expect(quotes.columns).toEqual([
      'quote_no',
      'status',
      'is_member',
      'revision_no',
      'created_at',
      'created_on',
      'expires_at',
      'items_count',
      'total_krw',
      'vat_krw',
    ]);
    expect(quotes.rows[0]?.slice(1, 4)).toEqual(['DRAFT', true, null]);
    answer(
      'SELECT (SELECT count(*) FROM stats.orders) AS o, (SELECT count(*) FROM stats.order_items) AS i, (SELECT count(*) FROM stats.revenue) AS r',
    );
    expect(
      statsAskResponseSchema.parse((await ask('합계').expect(200)).body).rows,
    ).toEqual([[0, 0, 0]]);
  });

  it.each([
    ['설정 없음', () => new StatsQueryRunner(undefined, appUser)],
    [
      '앱 계정으로 접속',
      () => new StatsQueryRunner(process.env.DATABASE_URL, appUser),
    ],
    [
      '슈퍼유저로 접속',
      () => new StatsQueryRunner(process.env.DATABASE_URL, 'someone'),
    ],
    [
      '읽기 역할 멤버지만 DB를 만들 수 있는 계정',
      () => new StatsQueryRunner(asUser(wide, password), appUser),
    ],
  ])('읽기 계정 설정이 잘못되면(%s) 실행하지 않고 503', async (_, runner) => {
    await expect(runner().run('SELECT 1')).rejects.toMatchObject({
      status: 503,
      details: { reason: 'NOT_CONFIGURED' },
    });
  });

  it('문장 안의 pg_notify는 롤백돼 앱이 듣는 신호로 나가지 않는다', async () => {
    const listener = new Client({ connectionString: process.env.DATABASE_URL });
    await listener.connect();
    const received: string[] = [];
    listener.on('notification', (n) => received.push(n.channel));
    try {
      await listener.query('LISTEN quote_events; LISTEN analysis_events');
      answer(
        "SELECT pg_notify('quote_events', 'Q-FAKE') AS a, pg_notify('analysis_events', 'x') AS b FROM generate_series(1, 3)",
      );
      await ask('신호').expect(200);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(received).toEqual([]);
    } finally {
      await listener.end();
    }
  });

  it('질문의 개인정보가 SQL로 옮겨 와도 기록의 원출력·SQL은 가린다', async () => {
    answer(
      "SELECT count(*) AS n FROM stats.orders WHERE order_no <> 'kim@example.com'",
    );
    await ask('kim@example.com 말고 주문 수').expect(200);
    const [log] = await harness.db
      .select()
      .from(s.aiCallLogs)
      .where(eq(s.aiCallLogs.kind, 'STATS_ASK'))
      .orderBy(desc(s.aiCallLogs.createdAt))
      .limit(1);
    expect(JSON.stringify(log)).not.toContain('kim@example.com');
    expect(log?.result).toMatchObject({ rowCount: 1 });
  });
});
