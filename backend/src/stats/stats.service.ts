import { Inject, Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { orderStatus } from '../db/schema';
import {
  bucketStarts,
  kstToday,
  summaryRange,
  timeseriesRange,
  type StatsRange,
} from './stats-range';
import type {
  StatsSummary,
  StatsSummaryQuery,
  StatsTimeseries,
  StatsTimeseriesQuery,
} from './stats.schema';

/**
 * 매출 원장 (docs/api.md 9장, 공급가·결제일/환불일 기준).
 * 재제작 입금에는 공급가가 없어 주문별 n번째 고객 귀책 청구(0원 제외)와 n번째 재제작 입금을 짝짓는다.
 * 미납 청구가 있으면 다시 출력하지 못하고(assertRemakePaid) 되돌림은 출력 뒤에만 되므로 청구와 입금이 번갈아 생긴다.
 */
const revenueLedger = sql`
  WITH remake_charges AS (
    SELECT order_id, remake_charge_krw AS amount,
           row_number() OVER (PARTITION BY order_id ORDER BY seq) AS n
    FROM order_status_events
    WHERE is_rollback AND applied AND fault = 'CUSTOMER' AND remake_charge_krw > 0
  ), remake_payments AS (
    SELECT order_id, occurred_at,
           row_number() OVER (PARTITION BY order_id ORDER BY created_at, id) AS n
    FROM payments
    WHERE kind = 'PAYMENT' AND purpose = 'REMAKE' AND status = 'SUCCEEDED'
  ), revenue AS (
    SELECT p.occurred_at, 'ORDER' AS kind, o.total_krw AS amount
    FROM payments p JOIN orders o ON o.id = p.order_id
    WHERE p.kind = 'PAYMENT' AND p.purpose = 'ORDER' AND p.status = 'SUCCEEDED'
    UNION ALL
    SELECT rp.occurred_at, 'REMAKE', rc.amount
    FROM remake_payments rp JOIN remake_charges rc USING (order_id, n)
    UNION ALL
    SELECT p.occurred_at, 'REFUND', -o.total_krw
    FROM payments p JOIN orders o ON o.id = p.order_id
    WHERE p.kind = 'REFUND' AND p.purpose = 'ORDER' AND p.status = 'SUCCEEDED'
  )`;

const createdAt = sql.raw('created_at'); // orders 접수 시각
const occurredAt = sql.raw('occurred_at'); // revenue 결제·환불 시각

// shortcut: orders·payments 전체를 훑는다 (인덱스 없음). 주문이 수만 건을 넘으면 created_at·occurred_at 인덱스 추가
const inRange = (column: SQL, { from, to }: StatsRange) =>
  sql`${column} >= ${from}::date::timestamp AT TIME ZONE 'Asia/Seoul'
    AND ${column} < (${to}::date + 1)::timestamp AT TIME ZONE 'Asia/Seoul'`;

/** bigint 합계는 text로 받아 안전 정수인지 확인한다 */
function int(value: string | null): number {
  const n = Number(value ?? 0);
  if (!Number.isSafeInteger(n))
    throw new Error('통계 값을 안전하게 처리할 수 없습니다.');
  return n;
}

@Injectable()
export class StatsService {
  constructor(@Inject(DRIZZLE) private readonly db: Db) {}

  async summary(query: StatsSummaryQuery): Promise<StatsSummary> {
    const range = summaryRange(query, kstToday());
    // 한 문장으로 읽어 상태별 건수·매출이 같은 시점 기준이 되게 한다
    const { rows } = await this.db.execute<{
      statusCounts: Record<string, string> | null;
      orderCount: string;
      orderKrw: string | null;
      remakeKrw: string | null;
      refundKrw: string | null;
      netKrw: string | null;
    }>(sql`${revenueLedger}
      SELECT
        (SELECT jsonb_object_agg(status, n::text)
           FROM (SELECT status, count(*) AS n FROM orders GROUP BY status) s
        ) AS "statusCounts",
        (SELECT count(*)::text FROM orders WHERE ${inRange(createdAt, range)}) AS "orderCount",
        sum(amount) FILTER (WHERE kind = 'ORDER')::text AS "orderKrw",
        sum(amount) FILTER (WHERE kind = 'REMAKE')::text AS "remakeKrw",
        (-sum(amount) FILTER (WHERE kind = 'REFUND'))::text AS "refundKrw",
        sum(amount)::text AS "netKrw"
      FROM revenue
      WHERE ${inRange(occurredAt, range)}`);
    const row = rows[0];
    if (!row) throw new Error('통계를 읽지 못했습니다.');
    const statusCounts = Object.fromEntries(
      orderStatus.enumValues.map((s) => [
        s,
        int(row.statusCounts?.[s] ?? null),
      ]),
    ) as StatsSummary['statusCounts'];
    return {
      ...range,
      statusCounts,
      orderCount: int(row.orderCount),
      revenue: {
        orderKrw: int(row.orderKrw),
        remakeKrw: int(row.remakeKrw),
        refundKrw: int(row.refundKrw),
        netKrw: int(row.netKrw),
      },
    };
  }

  async timeseries(query: StatsTimeseriesQuery): Promise<StatsTimeseries> {
    const { metric, granularity } = query;
    const range = timeseriesRange(query, granularity, kstToday());
    const unit = granularity.toLowerCase(); // date_trunc: day·week(월요일)·month
    const bucket = (column: SQL) =>
      sql`date_trunc(${unit}, ${column} AT TIME ZONE 'Asia/Seoul')::date::text`;
    const { rows } = await this.db.execute<{ start: string; value: string }>(
      metric === 'ORDERS'
        ? sql`SELECT ${bucket(createdAt)} AS start, count(*)::text AS value
            FROM orders WHERE ${inRange(createdAt, range)} GROUP BY 1`
        : sql`${revenueLedger}
            SELECT ${bucket(occurredAt)} AS start, sum(amount)::text AS value
            FROM revenue WHERE ${inRange(occurredAt, range)} GROUP BY 1`,
    );
    const values = new Map(rows.map((r) => [r.start, int(r.value)]));
    return {
      metric,
      granularity,
      ...range,
      points: bucketStarts(range, granularity).map((start) => ({
        start,
        value: values.get(start) ?? 0,
      })),
    };
  }
}
