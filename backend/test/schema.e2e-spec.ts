import { Pool, type PoolClient } from 'pg';

/**
 * ERD 9장 DB 제약이 실제 PostgreSQL에서 동작하는지 확인한다 (마이그레이션 적용 후).
 * 모든 쓰기는 한 트랜잭션 안에서 하고 끝에 롤백하므로 DB에 남는 것이 없다.
 */
const hasDb = Boolean(process.env.DATABASE_URL);
const describeIfDb = hasDb ? describe : describe.skip;

const PG_CHECK_VIOLATION = '23514';
const PG_UNIQUE_VIOLATION = '23505';
const PG_RAISE_EXCEPTION = 'P0001';

async function expectPgError(
  client: PoolClient,
  sql: string,
  code: string,
): Promise<void> {
  await client.query('SAVEPOINT sp');
  let caught: unknown;
  try {
    await client.query(sql);
  } catch (err) {
    caught = err;
  }
  await client.query('ROLLBACK TO SAVEPOINT sp');
  expect((caught as { code?: string } | undefined)?.code).toBe(code);
}

function firstRow<T>(rows: T[]): T {
  const [row] = rows;
  if (!row) throw new Error('RETURNING 결과가 없음');
  return row;
}

describeIfDb('DB 제약 (ERD 9장)', () => {
  let pool: Pool;
  let client: PoolClient;
  const ids = {
    user: '',
    policy: '',
    quote: '',
    revision: '',
    file: '',
    order: '',
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    client = await pool.connect();
    await client.query('BEGIN');

    const user = await client.query<{ id: string }>(
      `INSERT INTO users (id, public_id, email, role, status)
       VALUES (gen_random_uuid(), 'usr_test01', 'schema-test@example.com', 'CUSTOMER', 'ACTIVE')
       RETURNING id`,
    );
    ids.user = firstRow(user.rows).id;

    const policy = await client.query<{ id: string }>(
      `INSERT INTO pricing_policies (id, version, status, snapshot)
       VALUES (gen_random_uuid(), 'test-v1', 'RETIRED', '{}') RETURNING id`, // 시드된 ACTIVE 정책과 부딪히지 않게
    );
    ids.policy = firstRow(policy.rows).id;

    const file = await client.query<{ id: string }>(
      `INSERT INTO uploaded_files (id, public_id, owner_id, kind, format, upload_key, unit, status)
       VALUES (gen_random_uuid(), 'fil_test01', $1, 'MODEL', 'STL', 'uploads/x', 'MM', 'UPLOADED')
       RETURNING id`,
      [ids.user],
    );
    ids.file = firstRow(file.rows).id;

    const quote = await client.query<{ id: string }>(
      `INSERT INTO quotes (id, quote_no, customer_id, status)
       VALUES (gen_random_uuid(), 'Q-TEST-0001', $1, 'QUOTED') RETURNING id`,
      [ids.user],
    );
    ids.quote = firstRow(quote.rows).id;

    const revision = await client.query<{ id: string }>(
      `INSERT INTO quote_revisions (id, quote_id, revision_no, pricing_policy_id, machine_profile_code, created_by_type, vat_rate)
       VALUES (gen_random_uuid(), $1, 1, $2, 'SLA_F4', 'CUSTOMER', 0.1) RETURNING id`,
      [ids.quote, ids.policy],
    );
    ids.revision = firstRow(revision.rows).id;
  });

  afterAll(async () => {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  });

  it('파일·견적의 소유자는 회원 또는 비회원 세션 중 정확히 하나', async () => {
    await expectPgError(
      client,
      `INSERT INTO uploaded_files (id, public_id, kind, format, upload_key, unit)
       VALUES (gen_random_uuid(), 'fil_test02', 'MODEL', 'STL', 'uploads/y', 'MM')`,
      PG_CHECK_VIOLATION,
    );
    await expectPgError(
      client,
      `INSERT INTO quotes (id, quote_no, customer_id, guest_session_id)
       VALUES (gen_random_uuid(), 'Q-TEST-0002', '${ids.user}', gen_random_uuid())`,
      PG_CHECK_VIOLATION,
    );
  });

  it('견적 품목 번호는 1~99, 수량은 1~10,000', async () => {
    await expectPgError(
      client,
      `INSERT INTO quote_items (id, quote_id, item_no, file_id)
       VALUES (gen_random_uuid(), '${ids.quote}', 100, '${ids.file}')`,
      PG_CHECK_VIOLATION,
    );
    await expectPgError(
      client,
      `INSERT INTO quote_items (id, quote_id, item_no, file_id, quantity)
       VALUES (gen_random_uuid(), '${ids.quote}', 1, '${ids.file}', 10001)`,
      PG_CHECK_VIOLATION,
    );
  });

  it('한 견적에 열린 검토는 1건만 (부분 unique)', async () => {
    const insert = (publicId: string, status: string) =>
      `INSERT INTO review_tasks (id, public_id, quote_id, quote_revision_id, status, reasons)
       VALUES (gen_random_uuid(), '${publicId}', '${ids.quote}', '${ids.revision}', '${status}', '[]')`;
    await client.query(insert('rvw_test01', 'REJECTED')); // 닫힌 검토는 여러 건 가능
    await client.query(insert('rvw_test02', 'OPEN'));
    await expectPgError(
      client,
      insert('rvw_test03', 'OPEN'),
      PG_UNIQUE_VIOLATION,
    );
  });

  it('검토 건의 리비전은 같은 견적의 것이어야 함 (복합 FK)', async () => {
    await expectPgError(
      client,
      `INSERT INTO review_tasks (id, public_id, quote_id, quote_revision_id, status, reasons)
       VALUES (gen_random_uuid(), 'rvw_test04', gen_random_uuid(), '${ids.revision}', 'OPEN', '[]')`,
      '23503',
    );
  });

  it('견적서 1장은 주문 1번만, 주문 이벤트는 append-only', async () => {
    const insertOrder = (orderNo: string) =>
      `INSERT INTO orders (id, order_no, customer_id, quote_id, quote_revision_id, items_total_krw, total_krw, vat_krw, vat_rate)
       VALUES (gen_random_uuid(), '${orderNo}', '${ids.user}', '${ids.quote}', '${ids.revision}', 7165, 7200, 720, 0.1)
       RETURNING id`;
    const order = await client.query<{ id: string }>(
      insertOrder('ORD-TEST-0001'),
    );
    ids.order = firstRow(order.rows).id;
    await expectPgError(
      client,
      insertOrder('ORD-TEST-0002'),
      PG_UNIQUE_VIOLATION,
    );

    await client.query(
      `INSERT INTO order_status_events (id, order_id, seq, to_status, applied, actor_type, source, occurred_at)
       VALUES (gen_random_uuid(), '${ids.order}', 1, 'RECEIVED', true, 'SYSTEM', 'WEB', now())`,
    );
    await expectPgError(
      client,
      `UPDATE order_status_events SET reason = 'x' WHERE order_id = '${ids.order}'`,
      PG_RAISE_EXCEPTION,
    );
    await expectPgError(
      client,
      `DELETE FROM order_status_events WHERE order_id = '${ids.order}'`,
      PG_RAISE_EXCEPTION,
    );
    // 되돌림 이벤트는 귀책 필수
    await expectPgError(
      client,
      `INSERT INTO order_status_events (id, order_id, seq, from_status, to_status, applied, is_rollback, actor_type, source, occurred_at)
       VALUES (gen_random_uuid(), '${ids.order}', 2, 'PRINTING', 'QUEUED', true, true, 'OPERATOR', 'WEB', now())`,
      PG_CHECK_VIOLATION,
    );
    // 고객 귀책 되돌림은 추가 청구액·재제작 납기 필수, 회사 귀책은 둘 다 없음
    const rollback = (seq: number, fault: string, extra: string) =>
      `INSERT INTO order_status_events (id, order_id, seq, from_status, to_status, applied, is_rollback, fault, remake_charge_krw, remake_due_date, actor_type, source, occurred_at)
       VALUES (gen_random_uuid(), '${ids.order}', ${seq}, 'PRINTING', 'QUEUED', true, true, '${fault}', ${extra}, 'OPERATOR', 'WEB', now())`;
    await expectPgError(
      client,
      rollback(2, 'CUSTOMER', 'NULL, NULL'),
      PG_CHECK_VIOLATION,
    );
    await expectPgError(
      client,
      rollback(2, 'COMPANY', "30000, '2026-10-28'"),
      PG_CHECK_VIOLATION,
    );
    await client.query(rollback(2, 'CUSTOMER', "30000, '2026-10-28'"));
    await client.query(rollback(3, 'COMPANY', 'NULL, NULL'));
  });

  it('활성 정책은 최대 1개 (부분 unique)', async () => {
    // 시드 전이면 첫 ACTIVE를 넣어 두고, 두 번째 ACTIVE가 막히는지 본다
    await client.query(
      `INSERT INTO pricing_policies (id, version, status, snapshot)
       SELECT gen_random_uuid(), 'test-active', 'ACTIVE', '{}'
       WHERE NOT EXISTS (SELECT 1 FROM pricing_policies WHERE status = 'ACTIVE')`,
    );
    await expectPgError(
      client,
      `INSERT INTO pricing_policies (id, version, status, snapshot)
       VALUES (gen_random_uuid(), 'test-v2', 'ACTIVE', '{}')`,
      PG_UNIQUE_VIOLATION,
    );
  });
});
