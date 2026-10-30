import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Tx } from '../common/idempotency.service';
import * as s from '../db/schema';
import { policySnapshotSchema } from '../policy/policy.schema';
import { expectedDueDate } from '../orders/order-creation.service';
import { REVIEW_NOTICE } from './quote-calculation';
import { isQuoteExpired } from './quote-expiry-rule';
import { dateOnly, quoteClock, type QuoteRow } from './quote.repository';
import type {
  FinalizedQuote,
  QuoteResultItem,
  QuoteSummary,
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
export async function readFinalizedQuote(
  tx: Tx,
  quote: QuoteRow,
  staff = false,
): Promise<FinalizedQuote> {
  if (quote.currentRevisionNo === null)
    throw new Error('확정 리비전 번호가 없습니다');
  const [row] = await tx
    .select({ revision: s.quoteRevisions, policy: s.pricingPolicies.snapshot })
    .from(s.quoteRevisions)
    .innerJoin(
      s.pricingPolicies,
      eq(s.pricingPolicies.id, s.quoteRevisions.pricingPolicyId),
    )
    .where(
      and(
        eq(s.quoteRevisions.quoteId, quote.id),
        eq(s.quoteRevisions.revisionNo, quote.currentRevisionNo),
      ),
    );
  if (!row) throw new Error('확정 견적의 리비전이 없습니다');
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
        })),
    },
  }));
  const revision = row.revision;
  const total = revision.totalKrw ?? 0;
  const partial = items.some((i) => i.price === null);
  const days = revision.leadTimeBusinessDays;
  const summary: QuoteSummary = {
    itemsTotal: revision.itemsTotalKrw ?? 0,
    total,
    vat: revision.vatKrw ?? 0,
    totalWithVat: total + (revision.vatKrw ?? 0),
    minimumOrderMet:
      !partial && total >= policy.settings.PRICING.minimum_order_krw,
    shortfallKrw: Math.max(
      0,
      policy.settings.PRICING.minimum_order_krw - total,
    ),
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
  const [task] =
    quote.status === 'IN_REVIEW'
      ? await tx
          .select()
          .from(s.reviewTasks)
          .where(
            and(
              eq(s.reviewTasks.quoteRevisionId, revision.id),
              eq(s.reviewTasks.status, 'OPEN'),
            ),
          )
      : [];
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
            expectedReplyAt: task?.expectedReplyAt?.toISOString() ?? null,
            reviewItemNos: [
              ...new Set(
                task?.reasons.flatMap((r) =>
                  r.itemNo === undefined ? [] : [r.itemNo],
                ) ?? [],
              ),
            ].sort((a, b) => a - b),
          }
        : null,
  };
}
