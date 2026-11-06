ALTER TYPE "public"."ai_call_kind" ADD VALUE 'STATS_ASK';--> statement-breakpoint
-- 자연어 통계 조회(S15P31D110-197)용 집계 뷰와 읽기 전용 역할. 개인정보·고객이 쓴 글은 넣지 않는다.
-- 역할은 클러스터 공용이라 없을 때만 만든다. 로그인 계정은 서버 운영자가 이 역할의 멤버로 따로 만든다 (backend/README.md)
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'orinu_stats_reader') THEN
    CREATE ROLE orinu_stats_reader NOLOGIN;
  END IF;
END $$;
--> statement-breakpoint
CREATE SCHEMA stats;
--> statement-breakpoint
REVOKE ALL ON SCHEMA stats FROM PUBLIC;
--> statement-breakpoint
CREATE VIEW stats.orders AS
SELECT o.order_no, o.status, o.payment_status,
  o.created_at, (o.created_at AT TIME ZONE 'Asia/Seoul')::date AS created_on,
  o.items_total_krw, o.total_krw, o.vat_krw, o.remake_count, o.remake_charge_krw,
  o.lead_time_business_days,
  (SELECT count(*) FROM public.order_items i WHERE i.order_id = o.id)::int AS items_count
FROM public.orders o;
--> statement-breakpoint
CREATE VIEW stats.order_items AS
SELECT o.order_no, i.item_no, o.status AS order_status,
  o.created_at AS ordered_at, (o.created_at AT TIME ZONE 'Asia/Seoul')::date AS ordered_on,
  i.material_code, i.quantity, i.layer_height_mm, i.finish_codes, i.pricing_source,
  i.unit_price_krw, i.line_total_krw, i.remake_count
FROM public.order_items i JOIN public.orders o ON o.id = i.order_id;
--> statement-breakpoint
-- 상태는 목록과 같은 기준: 기한이 지났거나 없는 QUOTED는 EXPIRED (ERD 4.17). 버린 견적 제외
CREATE VIEW stats.quotes AS
SELECT q.quote_no,
  CASE WHEN q.status = 'QUOTED' AND (q.expires_at IS NULL OR q.expires_at <= now())
    THEN 'EXPIRED'::public.quote_status ELSE q.status END AS status,
  q.customer_id IS NOT NULL AS is_member, q.current_revision_no AS revision_no,
  q.created_at, (q.created_at AT TIME ZONE 'Asia/Seoul')::date AS created_on, q.expires_at,
  (SELECT count(*) FROM public.quote_items qi WHERE qi.quote_id = q.id AND qi.removed_at IS NULL)::int AS items_count,
  r.total_krw, r.vat_krw
FROM public.quotes q
LEFT JOIN public.quote_revisions r ON r.quote_id = q.id AND r.revision_no = q.current_revision_no
WHERE q.deleted_at IS NULL;
--> statement-breakpoint
-- 매출 원장 (docs/api.md 9장, 공급가·결제일/환불일 기준). GET /admin/stats/*도 이 뷰를 읽는다.
-- 재제작 입금에는 공급가가 없어 주문별 n번째 고객 귀책 청구(0원 제외)와 n번째 재제작 입금을 짝짓는다
CREATE VIEW stats.revenue AS
WITH remake_charges AS (
  SELECT order_id, remake_charge_krw AS amount,
         row_number() OVER (PARTITION BY order_id ORDER BY seq) AS n
  FROM public.order_status_events
  WHERE is_rollback AND applied AND fault = 'CUSTOMER' AND remake_charge_krw > 0
), remake_payments AS (
  SELECT order_id, occurred_at,
         row_number() OVER (PARTITION BY order_id ORDER BY created_at, id) AS n
  FROM public.payments
  WHERE kind = 'PAYMENT' AND purpose = 'REMAKE' AND status = 'SUCCEEDED'
), ledger AS (
  SELECT p.occurred_at, 'ORDER'::text AS kind, o.order_no, o.total_krw AS amount_krw
  FROM public.payments p JOIN public.orders o ON o.id = p.order_id
  WHERE p.kind = 'PAYMENT' AND p.purpose = 'ORDER' AND p.status = 'SUCCEEDED'
  UNION ALL
  SELECT rp.occurred_at, 'REMAKE', o.order_no, rc.amount
  FROM remake_payments rp
  JOIN remake_charges rc USING (order_id, n)
  JOIN public.orders o ON o.id = rp.order_id
  UNION ALL
  SELECT p.occurred_at, 'REFUND', o.order_no, -o.total_krw
  FROM public.payments p JOIN public.orders o ON o.id = p.order_id
  WHERE p.kind = 'REFUND' AND p.purpose = 'ORDER' AND p.status = 'SUCCEEDED'
)
SELECT occurred_at, (occurred_at AT TIME ZONE 'Asia/Seoul')::date AS occurred_on,
  kind, order_no, amount_krw
FROM ledger;
--> statement-breakpoint
-- 자연어 통계 조회의 행 크기 상한 (stats-sql.ts wrapStatsSql). 큰 칸이 Node로 오면 백엔드 프로세스가 죽으므로 DB에서 오류를 낸다
CREATE FUNCTION stats.row_too_large() RETURNS boolean LANGUAGE plpgsql VOLATILE AS $$
BEGIN
  RAISE EXCEPTION 'STATS_ROW_TOO_LARGE' USING ERRCODE = '54000';
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION stats.row_too_large() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION stats.row_too_large() TO orinu_stats_reader;
--> statement-breakpoint
GRANT USAGE ON SCHEMA stats TO orinu_stats_reader;
--> statement-breakpoint
GRANT SELECT ON ALL TABLES IN SCHEMA stats TO orinu_stats_reader;
