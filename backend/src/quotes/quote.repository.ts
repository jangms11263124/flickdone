import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Tx } from '../common/idempotency.service';
import * as s from '../db/schema';
import { ApiError } from '../common/api-error';
import { dfmEvaluationOptions } from '../dfm/dfm-check-setting';
import { policySnapshotSchema } from '../policy/policy.schema';
import {
  selectQuoteAnalysis,
  type AnalysisCandidate,
  type QuoteItem,
} from './quote-analysis';
import { isQuoteExpired } from './quote-expiry-rule';

export type QuoteRow = typeof s.quotes.$inferSelect;
export const dateOnly = (date: Date | null) =>
  date?.toISOString().slice(0, 10) ?? null;

export async function quoteClock(tx: Tx) {
  const { rows } = await tx.execute<{ now: string; date: string }>(sql`
    SELECT t.now::text AS now, (t.now AT TIME ZONE 'Asia/Seoul')::date::text AS date
    FROM (SELECT clock_timestamp() AS now) t`);
  const row = rows[0];
  if (!row) throw new Error('DB 시각을 조회하지 못했습니다');
  return { now: new Date(row.now), date: row.date };
}
export async function quoteItems(tx: Tx, quoteId: string) {
  return tx
    .select()
    .from(s.quoteItems)
    .where(
      and(eq(s.quoteItems.quoteId, quoteId), isNull(s.quoteItems.removedAt)),
    )
    .orderBy(asc(s.quoteItems.itemNo));
}
export async function quoteFiles(tx: Tx, ids: string[], lock = false) {
  if (!ids.length) return [];
  const query = tx
    .select()
    .from(s.uploadedFiles)
    .where(inArray(s.uploadedFiles.id, [...new Set(ids)]))
    .orderBy(s.uploadedFiles.id);
  return lock ? query.for('share') : query;
}
export async function analysisCandidates(
  db: Pick<Tx, 'select'>,
  ids: string[],
): Promise<AnalysisCandidate[]> {
  if (!ids.length) return [];
  return db
    .select({ job: s.analysisJobs, analysis: s.meshAnalyses })
    .from(s.analysisJobs)
    .innerJoin(
      s.meshAnalyses,
      eq(s.meshAnalyses.id, s.analysisJobs.meshAnalysisId),
    )
    .where(
      and(
        inArray(s.analysisJobs.fileId, ids),
        eq(s.analysisJobs.status, 'SUCCEEDED'),
      ),
    )
    .orderBy(desc(s.analysisJobs.finishedAt), desc(s.analysisJobs.id));
}
export async function findActiveQuotePolicy(
  db: Pick<Tx, 'select'>,
  lock = false,
) {
  const query = db
    .select()
    .from(s.pricingPolicies)
    .where(eq(s.pricingPolicies.status, 'ACTIVE'));
  const [row] = await (lock ? query.for('share') : query);
  return row
    ? { id: row.id, policy: policySnapshotSchema.parse(row.snapshot) }
    : null;
}

export async function activeQuotePolicy(tx: Tx) {
  const active = await findActiveQuotePolicy(tx, true);
  if (!active)
    throw new ApiError(503, 'POLICY_UNAVAILABLE', '견적 정책을 준비 중입니다');
  return active;
}
/**
 * 계산에 쓸 완전한 분석 결과 (잠금 밖 RAG 임베딩 준비용, ERD 4.12).
 * 재질이 정해진 업로드 완료 품목만. 미리보기·확정과 운영자 조정이 같이 쓴다
 */
export async function computableAnalyses(tx: Tx, items: QuoteItem[]) {
  const ids = items.map((i) => i.fileId);
  const files = await quoteFiles(tx, ids);
  const { policy } = await activeQuotePolicy(tx);
  const candidates = await analysisCandidates(tx, ids);
  const options = await dfmEvaluationOptions(tx);
  const rows = items.flatMap((item) => {
    const file = files.find((f) => f.id === item.fileId);
    const material = policy.materials.find(
      (m) => m.active && m.code === item.materialCode,
    );
    if (!file || !material || file.deletedAt || file.status !== 'UPLOADED')
      return [];
    const selected = selectQuoteAnalysis(
      policy,
      item,
      file,
      candidates,
      options,
    );
    return selected.complete && selected.analysis ? [selected.analysis] : [];
  });
  return [...new Map(rows.map((r) => [r.id, r])).values()];
}
/** 요청 품목의 3D 파일 (공개 id). 잠그지 않는다 → 잠금은 quoteFiles로 기존 파일과 함께 id 순 */
export async function filesByPublicId(tx: Tx, publicIds: string[]) {
  if (!publicIds.length) return [];
  return tx
    .select()
    .from(s.uploadedFiles)
    .where(inArray(s.uploadedFiles.publicId, [...new Set(publicIds)]));
}
/** 발급된 마지막 품목 번호 (뺀 품목 포함, 번호는 다시 쓰지 않음) */
export async function lastItemNo(tx: Tx, quoteId: string) {
  const [row] = await tx
    .select({
      max: sql<number>`coalesce(max(${s.quoteItems.itemNo}), 0)::int`,
    })
    .from(s.quoteItems)
    .where(eq(s.quoteItems.quoteId, quoteId));
  return row?.max ?? 0;
}
const EDITABLE = {
  estimate: ['DRAFT', 'QUOTED'],
  finalize: ['DRAFT'],
  revise: ['QUOTED'],
} as const satisfies Record<string, readonly QuoteRow['status'][]>;
export type EditMode = keyof typeof EDITABLE;
export function assertEditable(quote: QuoteRow, now: Date, mode: EditMode) {
  // 견적 받기는 DRAFT만 받으므로 만료(QUOTED·EXPIRED)보다 상태를 먼저 본다
  if (mode !== 'finalize' && isQuoteExpired(quote, now))
    throw new ApiError(410, 'QUOTE_EXPIRED', '견적의 주문 기한이 지났습니다');
  if (!(EDITABLE[mode] as readonly string[]).includes(quote.status))
    throw new ApiError(409, 'QUOTE_NOT_EDITABLE', '변경할 수 없는 견적입니다');
}
