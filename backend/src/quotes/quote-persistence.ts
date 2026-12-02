import { randomBytes } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import type { Tx } from '../common/idempotency.service';
import { uuidv7 } from '../common/uuid';
import * as s from '../db/schema';
import { waivesAck } from '../dfm/dfm-rules';
import type { PolicySnapshot } from '../policy/policy.schema';
import { reviewReplyAt } from './business-time';
import type { QuoteCalculation, CalculatedItem } from './quote-calculation';
import type { QuoteRow } from './quote.repository';
import type { RevisedItems } from './quote-revision';
import type { DfmExplanationJob } from './dfm-explanation.runner';
import type { QuoteActor } from './quote-access';

function itemSnapshot(
  entry: CalculatedItem,
  revisionId: string,
  quoteId: string,
) {
  const { item, line, analysis, dfm, response } = entry;
  // 가격은 응답 값(수동 단가 포함). MANUAL이면 원가·마진 칸은 비우고 엔진 값은 breakdown에만 (ERD 4.15)
  const engine = response.pricingSource === 'MANUAL' ? null : line;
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
    // 견적에 쓴 결과 = 출력 결과. 계산하지 못했어도(수리 실패·측정 미완료) 그 결과의 mm 파일로 출력한다 (ERD 4.10)
    outputMeshAnalysisId: analysis?.id ?? null,
    materialCode: item.materialCode,
    requestedMaterialText: item.requestedMaterialText,
    requestedFinishText: item.requestedFinishText,
    quantity: item.quantity,
    finishCodes: response.options.finishCodes,
    layerHeightMm: response.options.layerHeightMm?.toString() ?? null,
    orientation: response.options.orientation,
    materialCostKrw: engine?.materialCost ?? null,
    machineCostKrw: engine?.machineCost ?? null,
    finishCostKrw: engine?.finishCost ?? null,
    lineFixedCostKrw: response.price?.lineFixedCost ?? null,
    ragTimeFactor: engine?.rag.timeFactor.toString() ?? null,
    ragMaterialFactor: engine?.rag.materialFactor.toString() ?? null,
    costKrw: engine?.cost ?? null,
    marginRate: engine?.marginRate.toString() ?? null,
    marginKrw: engine?.margin ?? null,
    unitPriceKrw: response.price?.unitPrice ?? null,
    quantityDiscountRate:
      response.price?.quantityDiscountRate.toString() ?? null,
    lineTotalKrw: response.price?.lineTotal ?? null,
    leadTimeBusinessDays: response.leadTimeBusinessDays,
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
      ackRequired: !waivesAck(check),
      measuredValue: check.rawMeasured ?? check.measured?.toString() ?? null,
      threshold: check.threshold?.toString() ?? null,
      explanation: check.explanation,
      explanationSource: 'DEFAULT' as const,
    })),
  );
  // 커밋 뒤 AI 설명을 만들 품목 (판정한 분석 기준, F2-04)
  const explain = entries.flatMap(({ entry, snapshot }) =>
    entry.dfm?.checks.length && snapshot.outputMeshAnalysisId
      ? [
          {
            quoteRevisionItemId: snapshot.id,
            meshAnalysisId: snapshot.outputMeshAnalysisId,
            materialCode: snapshot.materialCode,
            checks: entry.dfm.checks,
          },
        ]
      : [],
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
  // top_k는 정책값이다. 큰 값도 PG의 바인드 매개변수 65,535개 한도를 넘기지 않는다. 근거가 없으면 돌지 않는다
  const batchSize = first ? Math.floor(65535 / Object.keys(first).length) : 1;
  for (let offset = 0; offset < matches.length; offset += batchSize)
    await tx
      .insert(s.ragMatches)
      .values(matches.slice(offset, offset + batchSize));
  return explain;
}
type RevisionInput = {
  policyId: string;
  policy: PolicySnapshot;
  calculation: QuoteCalculation;
  requestedDueDate: string | null;
  now: Date;
};

/** 리비전 1개와 품목 스냅샷 저장. 고객(견적 받기·옵션 변경)과 운영자 조정이 같이 쓴다 (ERD 4.7) */
export async function persistRevision(
  tx: Tx,
  quote: QuoteRow,
  author: {
    type: (typeof s.revisionCreatedByType.enumValues)[number];
    id: string | null;
    changeReason?: string;
  },
  input: RevisionInput,
) {
  const { policyId, policy, calculation, requestedDueDate, now } = input;
  const revisionId = uuidv7();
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
    createdByType: author.type,
    createdBy: author.id,
    changeReason: author.changeReason ?? null,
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
  const items = await persistItems(tx, calculation, revisionId, quote.id);
  const explanation: DfmExplanationJob = {
    quoteId: quote.id,
    quoteNo: quote.quoteNo,
    quoteRevisionId: revisionId,
    policyVersion: policy.version,
    items,
  };
  return { revisionId, revisionNo, explanation };
}

/** 작업 중 품목을 새 리비전과 같게 맞춘다: 뺀 품목 removedAt, 새 품목 추가, 옵션이 바뀐 품목만 갱신 (ERD 4.16) */
export async function saveRevisedItems(
  tx: Tx,
  change: RevisedItems,
  now: Date,
) {
  if (change.removed.length)
    await tx
      .update(s.quoteItems)
      .set({ removedAt: now })
      .where(
        inArray(
          s.quoteItems.id,
          change.removed.map((i) => i.id),
        ),
      );
  // 리비전 품목이 참조하므로 리비전보다 먼저 저장한다
  if (change.added.length) await tx.insert(s.quoteItems).values(change.added);
  for (const item of change.changed)
    await tx
      .update(s.quoteItems)
      .set({
        materialCode: item.materialCode,
        quantity: item.quantity,
        finishCodes: item.finishCodes,
        layerHeightMm: item.layerHeightMm,
        requestedMaterialText: null,
        requestedFinishText: null,
      })
      .where(eq(s.quoteItems.id, item.id));
}

export async function persistQuote(
  tx: Tx,
  quote: QuoteRow,
  actor: QuoteActor,
  input: RevisionInput & { businessStart: number; businessEnd: number },
) {
  const { policy, calculation, requestedDueDate, now } = input;
  const { revisionId, revisionNo, explanation } = await persistRevision(
    tx,
    quote,
    { type: 'CUSTOMER', id: actor.kind === 'USER' ? actor.id : null },
    input,
  );
  const review = calculation.reasons.length > 0;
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
        input.businessStart,
        input.businessEnd,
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
  return { quote: updated, explanation };
}
