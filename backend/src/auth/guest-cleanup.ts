import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { IdempotencyService } from '../common/idempotency.service';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { clearCustomerTexts } from '../quotes/customer-text';

const BATCH = 50;

/**
 * 회원 견적·주문 품목이 쓰는 파일. 품목 파일과 견적의 소유자는 늘 같아 정상이면 없지만 정의서 조건이라 남긴다.
 * 주문 품목의 파일은 회원 견적의 리비전 품목에서 복사하므로 리비전 품목 조건이 함께 막는다
 */
const usedByMember = sql`(
  EXISTS (SELECT 1 FROM quote_items qi JOIN quotes q ON q.id = qi.quote_id
           WHERE qi.file_id = f.id AND q.customer_id IS NOT NULL)
  OR EXISTS (SELECT 1 FROM quote_revision_items ri JOIN quotes q ON q.id = ri.quote_id
              WHERE ri.file_id = f.id AND q.customer_id IS NOT NULL)
  OR EXISTS (SELECT 1 FROM quotes q WHERE q.spec_file_id = f.id AND q.customer_id IS NOT NULL))`;

/** 삭제된 것을 포함해 파일·견적 행이 하나도 없는 세션 */
const empty = sql`NOT EXISTS (SELECT 1 FROM uploaded_files f WHERE f.guest_session_id = g.id)
   AND NOT EXISTS (SELECT 1 FROM quotes q WHERE q.guest_session_id = g.id)`;

/** BATCH개씩 더 없을 때까지. 잠겨 건너뛴 행은 다음 날 다시 본다 */
async function inBatches(run: () => Promise<number>): Promise<number> {
  let total = 0;
  let n: number;
  do {
    n = await run();
    total += n;
  } while (n === BATCH);
  return total;
}

/**
 * 비회원 세션 정리 (docs/erd.md 5.12 정리, api.md 2장). 매일 기록 정리가 부른다.
 * 만료 뒤에는 쿠키로 쓸 수도 가져올 수도 없어 세션 행만 잠그면 비회원 쪽 쓰기와 겹치지 않는다.
 * shortcut: guest_session_id·quote_items.file_id·quote_revision_items.file_id·ai_call_logs.quote_id 인덱스 없이 훑고,
 * 만료됐지만 비지 않은 세션도 매일 빈 세션 후보로 다시 확인한다. 하루 한 번이라 지금 규모는 괜찮음, 세션·견적이 수만 건이 되면 인덱스 추가
 */
@Injectable()
export class GuestCleanup {
  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly idempotency: IdempotencyService,
  ) {}

  /**
   * 만료 30일 지난 세션: 남은 파일 원본 삭제(deleted_at)·파일 이름 비움, 견적의 고객 원문 비움, 멱등성 키 삭제.
   * 견적 행은 남기고 원본 객체는 FilePurge가 지운다. 마친 세션은 purged_at으로 다시 훑지 않는다. 정리한 세션 수를 돌려준다
   */
  purgeExpired(): Promise<number> {
    return inBatches(() =>
      this.db.transaction(async (tx) => {
        const locked = await tx.execute<{ id: string }>(sql`
          SELECT id FROM guest_sessions
           WHERE purged_at IS NULL AND expires_at < now() - interval '30 days'
           ORDER BY expires_at LIMIT ${BATCH}
             FOR UPDATE SKIP LOCKED`);
        const ids = locked.rows.map((row) => row.id);
        if (!ids.length) return 0;
        const sessions = sql`ANY(${sql.param(ids)}::uuid[])`;
        // 잠금 순서: 세션 → 파일 → 견적 (ERD 1.5). 거절·1시간 정리·교체로 이미 지운 파일도 이름은 비운다
        await tx.execute(sql`
          UPDATE uploaded_files f
             SET deleted_at = coalesce(f.deleted_at, now()), original_name = NULL
           WHERE f.guest_session_id = ${sessions}
             AND (f.deleted_at IS NULL OR f.original_name IS NOT NULL)
             AND NOT ${usedByMember}`);
        const quotes = await tx.execute<{ id: string }>(sql`
          SELECT id FROM quotes WHERE guest_session_id = ${sessions}
           ORDER BY id FOR UPDATE`);
        await clearCustomerTexts(
          tx,
          quotes.rows.map((row) => row.id),
        );
        await this.idempotency.deleteScopes(tx, 'GUEST', ids);
        await tx.execute(sql`
          UPDATE guest_sessions SET purged_at = now() WHERE id = ${sessions}`);
        return ids.length;
      }),
    );
  }

  /**
   * 만료된 빈 세션을 지운다 (업무 기록이 아님). 삭제된 파일 행이라도 남은 세션은 남긴다.
   * 잠근 뒤 새 문장으로 다시 확인한다 → 잠금 전에 커밋된 파일·견적을 보고, 잠근 뒤에는 새 행이 이 세션을 참조하지 못한다
   */
  deleteEmpty(): Promise<number> {
    return inBatches(() =>
      this.db.transaction(async (tx) => {
        const locked = await tx.execute<{ id: string }>(sql`
          SELECT g.id FROM guest_sessions g WHERE g.expires_at < now() AND ${empty}
           LIMIT ${BATCH} FOR UPDATE SKIP LOCKED`);
        if (!locked.rows.length) return 0;
        const result = await tx.execute(sql`
          DELETE FROM guest_sessions g
           WHERE g.id = ANY(${sql.param(locked.rows.map((row) => row.id))}::uuid[])
             AND ${empty}`);
        return result.rowCount ?? 0;
      }),
    );
  }
}
