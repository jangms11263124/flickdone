import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Tx } from '../common/idempotency.service';
import { uuidv7 } from '../common/uuid';
import * as s from '../db/schema';
import type { PolicySnapshot } from '../policy/policy.schema';
import { reviewReplyAt } from './business-time';
import type { QuoteCalculation, CalculatedItem } from './quote-calculation';
import type { QuoteRow } from './quote.repository';
import type { QuoteActor } from './quote-access';

function itemSnapshot(
  entry: CalculatedItem,
  revisionId: string,
  quoteId: string,
) {
  const { item, line, analysis, dfm, response } = entry;
  return {
    id: uuidv7(),
    quoteRevisionId: revisionId,
    quoteId,
    quoteItemId: item.id,
    itemNo: item.itemNo,
    fileId: item.fileId,
    calcStatus: response.calcStatus,
    pricingSource: response.pricingSource,
    meshAnalysisId: line ? (analysis?.id ?? null) : null,
    outputMeshAnalysisId:
      line || analysis?.repairStatus === 'FAILED'
        ? (analysis?.id ?? null)
        : null,
    materialCode: item.materialCode,
    requestedMaterialText: item.requestedMaterialText,
    requestedFinishText: item.requestedFinishText,
    quantity: item.quantity,
    finishCodes: response.options.finishCodes,
    layerHeightMm: response.options.layerHeightMm?.toString() ?? null,
    orientation: line?.orientation ?? null,
    materialCostKrw: line?.materialCost ?? null,
    machineCostKrw: line?.machineCost ?? null,
    finishCostKrw: line?.finishCost ?? null,
    lineFixedCostKrw: line?.lineFixedCost ?? null,
    ragTimeFactor: line?.rag.timeFactor.toString() ?? null,
    ragMaterialFactor: line?.rag.materialFactor.toString() ?? null,
    costKrw: line?.cost ?? null,
    marginRate: line?.marginRate.toString() ?? null,
    marginKrw: line?.margin ?? null,
    unitPriceKrw: line?.unitPrice ?? null,
    quantityDiscountRate: line?.quantityDiscountRate.toString() ?? null,
    lineTotalKrw: line?.lineTotal ?? null,
    leadTimeBusinessDays: line?.leadTimeBusinessDays ?? null,
    dfmVerdict: dfm?.verdict ?? null,
    breakdown: {
      ...line,
      analysisStatus: entry.analysisStatus,
      measurementIssues: dfm?.measurementIssues ?? [],
      incompleteMeasurements: dfm?.incompleteMeasurements ?? [],
    },
  } satisfies typeof s.quoteRevisionItems.$inferInsert;
}

async function persistItems(
  tx: Tx,
  calculation: QuoteCalculation,
  revisionId: string,
  quoteId: string,
) {
  const entries = calculation.items.map((entry) => ({
    entry,
    snapshot: itemSnapshot(entry, revisionId, quoteId),
  }));
  const items = entries.map(({ snapshot }) => snapshot);
  const checks = entries.flatMap(({ entry, snapshot }) =>
    (entry.dfm?.checks ?? []).map((check) => ({
      id: uuidv7(),
      quoteRevisionItemId: snapshot.id,
      ruleCode: check.ruleCode,
      verdict: check.verdict,
      measuredValue: check.rawMeasured ?? check.measured?.toString() ?? null,
      threshold: check.threshold?.toString() ?? null,
      explanation: check.explanation,
      explanationSource: 'DEFAULT' as const,
    })),
  );
  const matches = entries.flatMap(({ entry, snapshot }) =>
    (entry.line?.rag.matches ?? []).map((match, rank) => ({
      id: uuidv7(),
      quoteRevisionItemId: snapshot.id,
      printHistoryId: match.historyId,
      rank: rank + 1,
      similarity: match.similarity.toString(),
      timeRatio: match.timeRatio.toString(),
      materialRatio: match.materialRatio.toString(),
      excluded: match.excluded,
    })),
  );
  // 부모 품목을 먼저 저장하고 같은 트랜잭션에서 자식 테이블별 한 번씩 저장한다.
  if (items.length) await tx.insert(s.quoteRevisionItems).values(items);
  if (checks.length) await tx.insert(s.dfmResults).values(checks);
  const first = matches[0];
  if (!first) return;
  // top_k는 정책값이다. 큰 값도 PG의 바인드 매개변수 65,535개 한도를 넘기지 않는다.
  const batchSize = Math.floor(65535 / Object.keys(first).length);
  for (let offset = 0; offset < matches.length; offset += batchSize)
    await tx
      .insert(s.ragMatches)
      .values(matches.slice(offset, offset + batchSize));
}
export async function persistQuote(
  tx: Tx,
  quote: QuoteRow,
  actor: QuoteActor,
  input: {
    policyId: string;
    policy: PolicySnapshot;
    calculation: QuoteCalculation;
    requestedDueDate: string | null;
    now: Date;
    businessStart: number;
    businessEnd: number;
  },
) {
  const {
    policyId,
    policy,
    calculation,
    requestedDueDate,
    now,
    businessStart,
    businessEnd,
  } = input;
  const revisionId = uuidv7();
  const review = calculation.reasons.length > 0;
  const revisionNo = (quote.currentRevisionNo ?? 0) + 1;
  const verdicts = new Set(
    calculation.items.flatMap((i) => (i.dfm?.verdict ? [i.dfm.verdict] : [])),
  );
  const verdict =
    s.dfmVerdict.enumValues.toReversed().find((v) => verdicts.has(v)) ?? null;
  await tx.insert(s.quoteRevisions).values({
    id: revisionId,
    quoteId: quote.id,
    revisionNo,
    pricingPolicyId: policyId,
    machineProfileCode: policy.settings.PRICING.default_machine_code,
    embeddingVersion: calculation.embeddingVersion,
    createdByType: 'CUSTOMER',
    createdBy: actor.kind === 'USER' ? actor.id : null,
    requestedDueDate: requestedDueDate ? new Date(requestedDueDate) : null,
    itemsTotalKrw: calculation.summary.itemsTotal,
    totalKrw: calculation.summary.total,
    vatRate: policy.settings.PRICING.vat_rate.toString(),
    vatKrw: calculation.summary.vat,
    currency: 'KRW',
    leadTimeBusinessDays: calculation.summary.leadTimeBusinessDays,
    dfmVerdict: verdict,
    createdAt: now,
  });
  await persistItems(tx, calculation, revisionId, quote.id);
  if (review)
    await tx.insert(s.reviewTasks).values({
      id: uuidv7(),
      publicId: `rvt_${randomBytes(12).toString('base64url')}`,
      quoteId: quote.id,
      quoteRevisionId: revisionId,
      reasons: calculation.reasons,
      expectedReplyAt: reviewReplyAt(
        now,
        policy.settings.REVIEW.reply_target_business_hours,
        policy.settings.CALENDAR.holidays,
        businessStart,
        businessEnd,
      ),
    });
  const [updated] = await tx
    .update(s.quotes)
    .set({
      status: review ? 'IN_REVIEW' : 'QUOTED',
      currentRevisionNo: revisionNo,
      expiresAt: review
        ? null
        : new Date(
            now.getTime() +
              policy.settings.PRICING.quote_validity_days * 86400000,
          ),
      requestedDueDate: requestedDueDate ? new Date(requestedDueDate) : null,
      updatedAt: now,
    })
    .where(eq(s.quotes.id, quote.id))
    .returning();
  if (!updated) throw new Error('견적 저장 결과가 없습니다');
  return updated;
}
