import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  lte,
  max,
  sql,
} from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../common/idempotency.service';
import * as s from '../db/schema';
import { policySnapshotSchema } from '../policy/policy.schema';
import { expectedDueDate } from '../orders/order-creation.service';
import { minimumOrder } from '../pricing/minimum-order';
import { REVIEW_NOTICE } from './quote-calculation';
import { isQuoteExpired } from './quote-expiry-rule';
import { dateOnly, quoteClock, type QuoteRow } from './quote.repository';
import type {
  FinalizedQuote,
  QuoteResultItem,
  QuoteSummary,
  RevisionDetail,
  ragMatchSchema,
} from './quote.schema';

const num = (value: string | null) => (value === null ? null : Number(value));
type Item = typeof s.quoteRevisionItems.$inferSelect;
function storedPrice(item: Item, staff: boolean) {
  if (item.unitPriceKrw === null || item.lineTotalKrw === null) return null;
  const price = {
    unitPrice: item.unitPriceKrw,
    quantityDiscountRate: num(item.quantityDiscountRate) ?? 1,
    lineFixedCost: item.lineFixedCostKrw ?? 0,
    lineTotal: item.lineTotalKrw,
  };
  return staff
    ? {
        ...price,
        materialCost: item.materialCostKrw,
        machineCost: item.machineCostKrw,
        finishCost: item.finishCostKrw,
        ragTimeFactor: num(item.ragTimeFactor),
        ragMaterialFactor: num(item.ragMaterialFactor),
        cost: item.costKrw,
        marginRate: num(item.marginRate),
        margin: item.marginKrw,
      }
    : price;
}
/** 리비전 1개의 품목·가격·DFM·합계 (견적 상세와 리비전 상세가 같이 쓴다). 없는 번호면 null */
async function readRevision(
  tx: Tx,
  quoteId: string,
  revisionNo: number,
  staff: boolean,
) {
  const [row] = await tx
    .select({ revision: s.quoteRevisions, policy: s.pricingPolicies.snapshot })
    .from(s.quoteRevisions)
    .innerJoin(
      s.pricingPolicies,
      eq(s.pricingPolicies.id, s.quoteRevisions.pricingPolicyId),
    )
    .where(
      and(
        eq(s.quoteRevisions.quoteId, quoteId),
        eq(s.quoteRevisions.revisionNo, revisionNo),
      ),
    );
  if (!row) return null;
  const policy = policySnapshotSchema.parse(row.policy);
  const rows = await tx
    .select({
      item: s.quoteRevisionItems,
      file: s.uploadedFiles,
      job: s.analysisJobs.status,
    })
    .from(s.quoteRevisionItems)
    .innerJoin(
      s.uploadedFiles,
      eq(s.uploadedFiles.id, s.quoteRevisionItems.fileId),
    )
    .leftJoin(
      s.analysisJobs,
      eq(s.analysisJobs.id, s.uploadedFiles.currentAnalysisJobId),
    )
    .where(eq(s.quoteRevisionItems.quoteRevisionId, row.revision.id))
    .orderBy(s.quoteRevisionItems.itemNo);
  const checks = rows.length
    ? await tx
        .select()
        .from(s.dfmResults)
        .where(
          inArray(
            s.dfmResults.quoteRevisionItemId,
            rows.map((r) => r.item.id),
          ),
        )
        .orderBy(asc(s.dfmResults.ruleCode))
    : [];
  const items: QuoteResultItem[] = rows.map(({ item, file, job }) => ({
    itemNo: item.itemNo,
    file: { fileId: file.publicId, name: file.originalName },
    analysis: { status: job },
    calcStatus: item.calcStatus,
    pricingSource: item.pricingSource,
    options: {
      materialCode: item.materialCode,
      quantity: item.quantity,
      finishCodes: item.finishCodes,
      layerHeightMm: num(item.layerHeightMm),
      orientation: item.orientation,
    },
    price: storedPrice(item, staff),
    leadTimeBusinessDays: item.leadTimeBusinessDays,
    dfm: {
      verdict: item.dfmVerdict,
      checks: checks
        .filter((c) => c.quoteRevisionItemId === item.id)
        .map((c) => ({
          ruleCode: c.ruleCode,
          verdict: c.verdict,
          measured: num(c.measuredValue),
          threshold: num(c.threshold),
          explanation: c.explanation ?? '',
          explanationSource: c.explanationSource,
          ackRequired: c.verdict === 'WARN' && c.ackRequired,
        })),
    },
  }));
  const revision = row.revision;
  const total = revision.totalKrw ?? 0;
  const partial = items.some((i) => i.price === null);
  const days = revision.leadTimeBusinessDays;
  const totalWithVat = total + (revision.vatKrw ?? 0);
  const minimum = minimumOrder(
    policy.settings.PRICING.minimum_order_krw,
    totalWithVat,
  );
  const summary: QuoteSummary = {
    itemsTotal: revision.itemsTotalKrw ?? 0,
    total,
    vat: revision.vatKrw ?? 0,
    totalWithVat,
    minimumOrderMet: !partial && minimum.minimumOrderMet,
    shortfallKrw: minimum.shortfallKrw,
    partial,
    leadTimeBusinessDays: days,
    expectedDueDate:
      days === null || partial
        ? null
        : expectedDueDate(
            new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(
              revision.createdAt,
            ),
            days,
            policy.settings.CALENDAR.holidays,
          ),
  };
  return { revision, itemIds: rows.map((r) => r.item.id), items, summary };
}

export async function readFinalizedQuote(
  tx: Tx,
  quote: QuoteRow,
  staff = false,
): Promise<FinalizedQuote> {
  if (quote.currentRevisionNo === null)
    throw new Error('확정 리비전 번호가 없습니다');
  const found = await readRevision(
    tx,
    quote.id,
    quote.currentRevisionNo,
    staff,
  );
  if (!found) throw new Error('확정 견적의 리비전이 없습니다');
  const { revision, items, summary } = found;
  const task = await currentReviewTask(tx, quote.id, revision);
  const open = task?.status === 'OPEN' ? task : undefined;
  const [interpreted] = await tx
    .select({ at: max(s.aiCallLogs.createdAt) })
    .from(s.aiCallLogs)
    .where(
      and(
        eq(s.aiCallLogs.quoteId, quote.id),
        eq(s.aiCallLogs.kind, 'INTERPRET'),
        isNull(s.aiCallLogs.error),
        lte(s.aiCallLogs.createdAt, revision.createdAt),
      ),
    );
  // 목록(GET /quotes)과 같은 기준으로 기한이 지난 QUOTED는 EXPIRED로 보여 준다
  const { now } = await quoteClock(tx);
  return {
    quoteNo: quote.quoteNo,
    status: isQuoteExpired(quote, now) ? 'EXPIRED' : quote.status,
    currency: 'KRW',
    requestText: quote.requestText,
    customerNote: quote.customerNote,
    requestedDueDate: dateOnly(quote.requestedDueDate),
    expiresAt: quote.expiresAt?.toISOString() ?? null,
    revisionNo: revision.revisionNo,
    items,
    summary,
    review:
      quote.status === 'IN_REVIEW'
        ? {
            message: REVIEW_NOTICE,
            expectedReplyAt: open?.expectedReplyAt?.toISOString() ?? null,
            reviewItemNos: [
              ...new Set(
                open?.reasons.flatMap((r) =>
                  r.itemNo === undefined ? [] : [r.itemNo],
                ) ?? [],
              ),
            ].sort((a, b) => a - b),
          }
        : null,
    rejection:
      quote.status === 'REJECTED' &&
      task?.status === 'REJECTED' &&
      task.rejectionReason !== null &&
      task.resolvedAt !== null
        ? {
            reason: task.rejectionReason,
            rejectedAt: task.resolvedAt.toISOString(),
          }
        : null,
    timeline: {
      receivedAt: quote.createdAt.toISOString(),
      interpretedAt: interpreted?.at?.toISOString() ?? null,
      dfmCheckedAt: revision.createdAt.toISOString(),
      reviewRequestedAt: task?.createdAt.toISOString() ?? null,
      repliedAt: task?.resolvedAt?.toISOString() ?? null,
    },
  };
}

/**
 * 지금 차수에 해당하는 검토 건. 고객이 저장한 차수면 그 차수를 검토한 건,
 * 운영자가 조정해 만든 차수면 그 조정을 낳은(가장 최근) 검토 건이다. 검토를 거치지 않았으면 undefined
 */
async function currentReviewTask(
  tx: Tx,
  quoteId: string,
  revision: typeof s.quoteRevisions.$inferSelect,
) {
  const tasks = await tx
    .select()
    .from(s.reviewTasks)
    .where(eq(s.reviewTasks.quoteId, quoteId))
    .orderBy(desc(s.reviewTasks.createdAt));
  return (
    tasks.find((task) => task.quoteRevisionId === revision.id) ??
    (revision.createdByType === 'OPERATOR' ? tasks[0] : undefined)
  );
}

type RagMatch = z.infer<typeof ragMatchSchema>;
/** 리비전 품목별 RAG 근거 (운영자 화면: 리비전 상세·검토 건 상세) */
export async function readRagMatches(
  db: Pick<Tx, 'select'>,
  itemIds: string[],
) {
  const byItem = new Map<string, RagMatch[]>();
  if (!itemIds.length) return byItem;
  const rows = await db
    .select({ match: s.ragMatches, historyNo: s.printHistory.historyNo })
    .from(s.ragMatches)
    .innerJoin(
      s.printHistory,
      eq(s.printHistory.id, s.ragMatches.printHistoryId),
    )
    .where(inArray(s.ragMatches.quoteRevisionItemId, itemIds))
    .orderBy(asc(s.ragMatches.rank));
  for (const { match: m, historyNo } of rows)
    byItem.set(m.quoteRevisionItemId, [
      ...(byItem.get(m.quoteRevisionItemId) ?? []),
      {
        historyNo,
        rank: m.rank,
        similarity: Number(m.similarity),
        timeRatio: Number(m.timeRatio),
        materialRatio: Number(m.materialRatio),
        excluded: m.excluded,
      },
    ]);
  return byItem;
}

/** 리비전 목록 (오래된 차수부터). 가격 없는 품목이 있는 리비전은 청구 금액을 비운다 */
export async function listRevisions(tx: Tx, quoteId: string) {
  // shortcut: 페이지 없음. 리비전은 고객 변경·운영자 조정 때만 생겨 수십 개 안쪽, 늘어나면 page·size 추가
  const rows = await tx
    .select({
      revisionNo: s.quoteRevisions.revisionNo,
      createdByType: s.quoteRevisions.createdByType,
      changeReason: s.quoteRevisions.changeReason,
      createdAt: s.quoteRevisions.createdAt,
      total: s.quoteRevisions.totalKrw,
      vat: s.quoteRevisions.vatKrw,
      itemsCount: sql<number>`count(*)::int`,
      unpriced: sql<boolean>`bool_or(${s.quoteRevisionItems.lineTotalKrw} IS NULL)`,
    })
    .from(s.quoteRevisions)
    .innerJoin(
      s.quoteRevisionItems,
      eq(s.quoteRevisionItems.quoteRevisionId, s.quoteRevisions.id),
    )
    .where(eq(s.quoteRevisions.quoteId, quoteId))
    .groupBy(s.quoteRevisions.id)
    .orderBy(asc(s.quoteRevisions.revisionNo));
  const last = rows.at(-1)?.revisionNo;
  return rows.map(({ total, vat, unpriced, createdAt, ...row }) => ({
    ...row,
    current: row.revisionNo === last,
    totalWithVat:
      unpriced || total === null || vat === null ? null : total + vat,
    createdAt: createdAt.toISOString(),
  }));
}

/** 리비전 상세 (품목별). 직원이면 원가·마진과 RAG 근거를 넣는다. 없는 번호면 null */
export async function readRevisionDetail(
  tx: Tx,
  quote: QuoteRow,
  revisionNo: number,
  staff: boolean,
): Promise<RevisionDetail | null> {
  const found = await readRevision(tx, quote.id, revisionNo, staff);
  if (!found) return null;
  const { revision, itemIds, items, summary } = found;
  const matches = staff ? await readRagMatches(tx, itemIds) : null;
  return {
    quoteNo: quote.quoteNo,
    revisionNo,
    current: revisionNo === quote.currentRevisionNo,
    createdByType: revision.createdByType,
    changeReason: revision.changeReason,
    createdAt: revision.createdAt.toISOString(),
    requestedDueDate: dateOnly(revision.requestedDueDate),
    currency: 'KRW',
    items: items.map((item, index) => {
      if (!matches) return item;
      const itemId = itemIds[index];
      const ragMatches = itemId === undefined ? undefined : matches.get(itemId);
      return { ...item, ragMatches: ragMatches ?? [] };
    }),
    summary,
  };
}
