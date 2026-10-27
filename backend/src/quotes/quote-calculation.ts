import { ApiError } from '../common/api-error';
import { calculateQuote, type LineInput } from '../pricing/pricing-engine';
import { selectableLayerHeights } from '../policy/policy-edit';
import type { PolicySnapshot } from '../policy/policy.schema';
import type {
  DfmResult,
  AnalysisRow,
  QuoteItem,
  ModelFile,
} from './quote-analysis';
import type { RagResult } from './quote-rag.service';
import type { QuoteResultItem, QuoteSummary } from './quote.schema';

export type ReviewReason = { code: string; itemNo?: number };
export type CalculationItem = {
  item: QuoteItem;
  file: ModelFile;
  analysis: AnalysisRow | null;
  // 재질 미확정으로 dfm을 공개하지 않는 경우에도 측정 완료 여부는 별도로 유지한다.
  analysisComplete: boolean;
  dfm: DfmResult | null;
  analysisStatus: QuoteResultItem['analysis']['status'];
  rag: RagResult;
};
export type PricedLine = ReturnType<typeof calculateQuote>['lines'][number];
export type CalculatedItem = CalculationItem & {
  line: PricedLine | null;
  response: QuoteResultItem;
};
export type QuoteCalculation = {
  items: CalculatedItem[];
  summary: QuoteSummary;
  reasons: ReviewReason[];
  embeddingVersion: string | null;
};
export const REVIEW_NOTICE =
  '운영자가 확인 중입니다. 확인이 끝나면 견적 결과를 안내해 드려요.';
const numberOrNull = (v: string | null) => (v === null ? null : Number(v));
const invalidQuantity = (quantity: number | null) =>
  quantity !== null &&
  (!Number.isInteger(quantity) || quantity < 1 || quantity > 10000);
export function customerPrice(line: PricedLine) {
  return {
    unitPrice: line.unitPrice,
    quantityDiscountRate: line.quantityDiscountRate,
    lineFixedCost: line.lineFixedCost,
    lineTotal: line.lineTotal,
  };
}
export function validateQuoteOptions(
  policy: PolicySnapshot,
  item: QuoteItem,
  needsReview: boolean,
) {
  const fail = (message: string, code = 'VALIDATION_FAILED'): never => {
    throw new ApiError(400, code, message, { itemNo: item.itemNo });
  };
  const unknown = Boolean(
    item.requestedMaterialText?.trim() || item.requestedFinishText?.trim(),
  );
  const material = policy.materials.find(
    (m) => m.active && m.code === item.materialCode,
  );
  if (!material && !unknown && item.materialCode !== null)
    fail('선택할 수 없는 재질입니다');
  if ((!material || item.quantity === null) && !unknown && !needsReview)
    fail('재질과 수량을 입력해 주세요');
  if (invalidQuantity(item.quantity)) fail('수량은 1~10,000개입니다');
  for (const code of item.finishCodes) {
    if (!policy.finishes.some((f) => f.active && f.code === code))
      fail('선택할 수 없는 후공정입니다');
    if (material && !material.finishesAllowed.includes(code))
      fail(
        '재질과 함께 고를 수 없는 후공정입니다',
        'MATERIAL_FINISH_INCOMPATIBLE',
      );
  }
  if (!material) return null;
  const heights = selectableLayerHeights(policy, material);
  const machine = policy.machineProfiles.find(
    (m) => m.active && m.code === policy.settings.PRICING.default_machine_code,
  );
  const fallback = heights.includes(machine?.defaultLayerHeightMm ?? 0)
    ? machine!.defaultLayerHeightMm
    : Math.max(...heights);
  const layer =
    item.layerHeightMm === null ? fallback : Number(item.layerHeightMm);
  if (!heights.includes(layer)) fail('재질이 지원하지 않는 레이어 두께입니다');
  return { material, layer, unknown };
}
function responseItem(
  entry: CalculationItem,
  line: PricedLine | null,
): QuoteResultItem {
  const { item, file, dfm, analysisStatus } = entry;
  return {
    itemNo: item.itemNo,
    file: { fileId: file.publicId, name: file.originalName },
    analysis: { status: analysisStatus },
    calcStatus: line ? 'COMPUTED' : 'NOT_COMPUTED',
    pricingSource: line ? 'ENGINE' : null,
    options: {
      materialCode: item.materialCode,
      quantity: item.quantity,
      finishCodes: line
        ? [
            ...line.finishes.map((f) => f.code),
            ...line.lineFinishes.map((f) => f.code),
          ]
        : item.finishCodes,
      layerHeightMm: line?.layerHeightMm ?? numberOrNull(item.layerHeightMm),
      orientation: line?.orientation ?? null,
    },
    price: line ? customerPrice(line) : null,
    leadTimeBusinessDays: line?.leadTimeBusinessDays ?? null,
    dfm: {
      verdict: dfm?.verdict ?? null,
      checks: (dfm?.checks ?? []).map(
        ({ ruleCode, verdict, measured, threshold, explanation }) => ({
          ruleCode,
          verdict,
          measured,
          threshold,
          explanation,
        }),
      ),
    },
  };
}
export function calculateQuoteResult(
  policy: PolicySnapshot,
  date: string,
  requestedDueDate: string | null,
  entries: CalculationItem[],
  needsReview: boolean,
  extraReasons: ReviewReason[],
): QuoteCalculation {
  const inputs: LineInput[] = [];
  const reasons = [...extraReasons];
  for (const entry of entries) {
    const { item, dfm } = entry;
    const options = validateQuoteOptions(policy, item, needsReview);
    for (const code of dfm?.reviewReasons ?? [])
      reasons.push({ code, itemNo: item.itemNo });
    const unknown = Boolean(
      item.requestedMaterialText?.trim() || item.requestedFinishText?.trim(),
    );
    if (unknown)
      reasons.push({ code: 'UNKNOWN_MATERIAL_OR_FINISH', itemNo: item.itemNo });
    if (!entry.analysisComplete)
      reasons.push({ code: 'ANALYSIS_FAILED', itemNo: item.itemNo });
    if (!options || unknown || item.quantity === null || !dfm?.geometry)
      continue;
    if (!entry.rag.available)
      reasons.push({ code: 'RAG_UNAVAILABLE', itemNo: item.itemNo });
    inputs.push({
      itemNo: item.itemNo,
      materialCode: options.material.code,
      quantity: item.quantity,
      finishCodes: item.finishCodes,
      layerHeightMm: options.layer,
      geometry: dfm.geometry,
      dfmVerdict: dfm.verdict ?? 'PASS',
      ragMatches: entry.rag.matches,
    });
  }
  if (needsReview) reasons.push({ code: 'AI_UNRESOLVED' });
  const calculation = inputs.length
    ? calculateQuote(policy, {
        quoteDate: date,
        requestedDueDate,
        items: inputs,
      })
    : null;
  reasons.push(...(calculation?.reviewReasons ?? []));
  const lines = new Map(
    calculation?.lines.map((line) => [line.itemNo, line]) ?? [],
  );
  const partial = lines.size !== entries.length;
  const total = calculation?.total ?? 0;
  const summary: QuoteSummary = {
    itemsTotal: calculation?.itemsTotal ?? 0,
    total,
    vat: calculation?.vat ?? 0,
    totalWithVat: calculation?.totalWithVat ?? 0,
    minimumOrderMet:
      !partial && total >= policy.settings.PRICING.minimum_order_krw,
    shortfallKrw: Math.max(
      0,
      policy.settings.PRICING.minimum_order_krw - total,
    ),
    leadTimeBusinessDays: calculation?.leadTimeBusinessDays ?? null,
    expectedDueDate: partial ? null : (calculation?.expectedDueDate ?? null),
    partial,
  };
  return {
    items: entries.map((entry) => {
      const line = lines.get(entry.item.itemNo) ?? null;
      return { ...entry, line, response: responseItem(entry, line) };
    }),
    summary,
    reasons: [
      ...new Map(
        reasons.map((r) => [`${r.code}:${r.itemNo ?? ''}`, r]),
      ).values(),
    ],
    embeddingVersion:
      entries.find((e) => e.rag.embeddingVersion)?.rag.embeddingVersion ?? null,
  };
}
