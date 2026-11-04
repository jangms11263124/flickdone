-- ERD 4.3: order_status_events는 append-only (정의서 8.3). UPDATE·DELETE를 트리거로 차단한다.
CREATE OR REPLACE FUNCTION reject_order_status_event_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'order_status_events is append-only (% on %)', TG_OP, OLD.id
    USING ERRCODE = 'raise_exception';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER order_status_events_append_only
  BEFORE UPDATE OR DELETE ON "order_status_events"
  FOR EACH ROW EXECUTE FUNCTION reject_order_status_event_change();
