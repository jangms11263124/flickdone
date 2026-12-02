import { ApiError } from '../common/api-error';
import {
  appliedFinishes,
  calculateQuote,
  summarizeQuote,
  type LineInput,
} from '../pricing/pricing-engine';
import { minimumOrder } from '../pricing/minimum-order';
import { waivesAck } from '../dfm/dfm-rules';
import {
  isDemoResultFile,
  passedDfm,
} from '../model-jobs/master-mode/master-mode';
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
  // 미리보기에서만 true: 분석이 대기·처리 중이라 계산하지 않은 품목. ANALYSIS_FAILED로 세지 않는다.
  analysisPending?: boolean;
  // 시간 · 메모리 상한으로 측정을 끝까지 못 한 모델. 미완료면 ANALYSIS_FAILED 대신 COMPLEX_MODEL로 검토한다
  complexModel?: boolean;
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
/** 미리보기 안내. DRAFT는 견적 받기(finalize), QUOTED는 조건 바꾸기(revisions) 기준이다 */
export const PREVIEW_REVIEW_NOTICE = {
  DRAFT:
    '이대로 견적을 받으면 운영자 확인으로 넘어가며, 확인하는 동안에는 견적을 수정하거나 구매할 수 없어요.',
  QUOTED:
    '이대로 조건을 바꾸면 운영자 확인으로 넘어가며, 확인하는 동안에는 견적을 수정하거나 구매할 수 없어요.',
} as const;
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
/** allowBlank: 재질·수량이 비어 있어도 400 없이 계산에서 뺀다 (AI 미해결 견적, 미리보기) */
export function validateQuoteOptions(
  policy: PolicySnapshot,
  item: QuoteItem,
  allowBlank: boolean,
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
  if ((!material || item.quantity === null) && !unknown && !allowBlank)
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
      checks: (dfm?.checks ?? []).map((check) => ({
        ruleCode: check.ruleCode,
        verdict: check.verdict,
        measured: check.measured,
        threshold: check.threshold,
        explanation: check.explanation,
        explanationSource: 'DEFAULT' as const, // 저장 전 계산 결과
        ackRequired: check.verdict === 'WARN' && !waivesAck(check),
      })),
    },
  };
}
/**
 * 품목 하나의 운영자 확인 사유를 순서대로 reasons에 더한다(모델 사유 → 미등록 재질 · 후가공 → 분석 상태).
 * 미등록 재질 · 후가공 요청이 있는지 돌려준다
 */
function addItemReasons(
  entry: CalculationItem,
  demo: boolean,
  reasons: ReviewReason[],
): boolean {
  const { item, dfm } = entry;
  // 분석 작업이 시간 · 메모리 상한으로 끝나 결과가 없으면, 결과 없음(ANALYSIS_FAILED)은 COMPLEX_MODEL이 설명한다
  const jobComplex =
    entry.complexModel && !dfm?.reviewReasons.includes('COMPLEX_MODEL');
  for (const code of demo ? [] : (dfm?.reviewReasons ?? []))
    if (!(jobComplex && code === 'ANALYSIS_FAILED'))
      reasons.push({ code, itemNo: item.itemNo });
  const unknown = Boolean(
    item.requestedMaterialText?.trim() || item.requestedFinishText?.trim(),
  );
  if (unknown)
    reasons.push({ code: 'UNKNOWN_MATERIAL_OR_FINISH', itemNo: item.itemNo });
  // DFM에서 이미 COMPLEX_MODEL이 나왔으면 아래 Map이 같은 사유를 하나로 합친다
  if (!demo && entry.complexModel)
    reasons.push({ code: 'COMPLEX_MODEL', itemNo: item.itemNo });
  else if (!demo && !entry.analysisComplete && !entry.analysisPending)
    reasons.push({ code: 'ANALYSIS_FAILED', itemNo: item.itemNo });
  return unknown;
}

/** 엔진 사유에서 시연 결과 품목의 DFM_FAIL만 뺀다 */
function withoutDemoDfmFail<T extends ReviewReason>(
  reasons: readonly T[],
  demoItems: ReadonlySet<number>,
): T[] {
  return reasons.filter(
    (reason) =>
      !(
        reason.code === 'DFM_FAIL' &&
        reason.itemNo !== undefined &&
        demoItems.has(reason.itemNo)
      ),
  );
}

export function calculateQuoteResult(
  policy: PolicySnapshot,
  date: string,
  requestedDueDate: string | null,
  entries: CalculationItem[],
  needsReview: boolean,
  extraReasons: ReviewReason[],
  // 미리보기: 재질·수량이 빈 품목은 400 없이 price: null (docs/api.md 5장 estimate)
  preview = false,
): QuoteCalculation {
  // 마스터 모드(시연) 결과 파일 중 형상 분석을 끝까지 마친 품목만: 제작 검사를 모두 통과로 보이고(견적서 · 주문 확정에
  // 주의가 나오지 않게) 모델에서 나온 운영자 확인 사유를 뺀다. 고객 선택(고액 · 수량 · 납기 등) 사유는 남긴다.
  // 미리 돌린 분석을 붙이지 못해 일반 분석으로 넘어갔다가 실패 · 미완료가 되면 평소처럼 운영자 확인으로 보낸다
  // (가격 없는 품목이 검토 없이 견적 완료가 되지 않게, MR !460 리뷰)
  const demoItems = new Set(
    entries
      .filter((entry) => isDemoResultFile(entry.file) && entry.analysisComplete)
      .map((entry) => entry.item.itemNo),
  );
  entries = entries.map((entry) =>
    demoItems.has(entry.item.itemNo) && entry.dfm
      ? { ...entry, dfm: passedDfm(entry.dfm) }
      : entry,
  );
  const inputs: LineInput[] = [];
  const reasons = [...extraReasons];
  for (const entry of entries) {
    const { item, dfm } = entry;
    const options = validateQuoteOptions(policy, item, needsReview || preview);
    const demo = demoItems.has(item.itemNo);
    const unknown = addItemReasons(entry, demo, reasons);
    if (!options || unknown || item.quantity === null || !dfm?.geometry)
      continue;
    // 출력 이력 검색을 못 해도(rag.available false) 계수 1.0으로 금액을 내고 검토로 보내지 않는다.
    // 고객이 할 일이 없는 서버 문제라서다. 실패는 QuoteRagService가 경고 로그로 남긴다 (2026-11-19 사용자 결정)
    inputs.push({
      itemNo: item.itemNo,
      materialCode: options.material.code,
      quantity: item.quantity,
      finishCodes: item.finishCodes,
      layerHeightMm: options.layer,
      geometry: dfm.geometry,
      dfmVerdict: dfm.verdict ?? 'PASS',
      dfmCheckEnabled: dfm.dfmCheckEnabled,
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
  reasons.push(
    ...withoutDemoDfmFail(calculation?.reviewReasons ?? [], demoItems),
  );
  const lines = new Map(
    calculation?.lines.map((line) => [line.itemNo, line]) ?? [],
  );
  const partial = lines.size !== entries.length;
  const totalWithVat = calculation?.totalWithVat ?? 0;
  const minimum = minimumOrder(
    policy.settings.PRICING.minimum_order_krw,
    totalWithVat,
  );
  const summary: QuoteSummary = {
    itemsTotal: calculation?.itemsTotal ?? 0,
    total: calculation?.total ?? 0,
    vat: calculation?.vat ?? 0,
    totalWithVat,
    minimumOrderMet: !partial && minimum.minimumOrderMet,
    shortfallKrw: minimum.shortfallKrw,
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

/** 운영자가 정한 최종 개당 단가. 납기·방향은 계산하지 못한 품목만 받는다 (ERD 4.15) */
export type ManualPrice = {
  itemNo: number;
  unitPrice: number;
  leadTimeBusinessDays?: number | undefined;
  orientation?: QuoteResultItem['options']['orientation'] | undefined;
};

/**
 * 계산 결과에 운영자 수동 단가를 덮어쓰고 견적서 합계를 다시 낸다 (ERD 4.15 MANUAL 단가).
 * 계산한 품목은 엔진의 방향·납기·품목당 후공정비를 쓰고, 엔진 값은 line(breakdown)에 그대로 남는다.
 * 계산하지 못한 품목은 운영자 납기·방향과 정책의 품목당 후공정비(필수 포함)를 쓴다
 */
export function applyManualPrices(
  policy: PolicySnapshot,
  date: string,
  calculation: QuoteCalculation,
  prices: readonly ManualPrice[],
): QuoteCalculation {
  const items = calculation.items.map((entry): CalculatedItem => {
    const price = prices.find((p) => p.itemNo === entry.item.itemNo);
    if (!price) return entry;
    const { line, item, response } = entry;
    const quantity = item.quantity;
    if (quantity === null) throw new Error('수동 단가 품목의 수량이 없습니다');
    let options = response.options;
    let lineFixedCost = line?.lineFixedCost;
    let leadTimeBusinessDays = line?.leadTimeBusinessDays;
    if (!line) {
      const valid = validateQuoteOptions(policy, item, false);
      const finishes = appliedFinishes(policy, item.finishCodes);
      const perItem = finishes.filter((f) => f.pricingType === 'PER_ITEM');
      options = {
        ...options,
        // 엔진과 같은 순서: 개당(표면적) 후공정 → 품목당 후공정
        finishCodes: [
          ...finishes.filter((f) => f.pricingType !== 'PER_ITEM'),
          ...perItem,
        ].map((f) => f.code),
        layerHeightMm: valid?.layer ?? options.layerHeightMm,
        orientation: price.orientation ?? null,
      };
      lineFixedCost = perItem.reduce((sum, f) => sum + f.baseKrw, 0);
      leadTimeBusinessDays = price.leadTimeBusinessDays;
    }
    if (lineFixedCost === undefined || leadTimeBusinessDays === undefined)
      throw new Error('수동 단가 품목의 납기가 없습니다');
    return {
      ...entry,
      response: {
        ...response,
        pricingSource: 'MANUAL',
        options,
        price: {
          unitPrice: price.unitPrice,
          quantityDiscountRate: 1,
          lineFixedCost,
          lineTotal: price.unitPrice * quantity + lineFixedCost,
        },
        leadTimeBusinessDays,
      },
    };
  });
  const priced = items.flatMap(({ response: r }) =>
    r.price && r.leadTimeBusinessDays !== null
      ? [
          {
            lineTotal: r.price.lineTotal,
            leadTimeBusinessDays: r.leadTimeBusinessDays,
          },
        ]
      : [],
  );
  const partial = priced.length !== items.length;
  const totals = priced.length ? summarizeQuote(policy, date, priced) : null;
  return {
    ...calculation,
    items,
    summary: {
      itemsTotal: totals?.itemsTotal ?? 0,
      total: totals?.total ?? 0,
      vat: totals?.vat ?? 0,
      totalWithVat: totals?.totalWithVat ?? 0,
      minimumOrderMet: !partial && (totals?.minimumOrderMet ?? false),
      shortfallKrw:
        totals?.shortfallKrw ?? policy.settings.PRICING.minimum_order_krw,
      leadTimeBusinessDays: totals?.leadTimeBusinessDays ?? null,
      expectedDueDate: partial ? null : (totals?.expectedDueDate ?? null),
      partial,
    },
  };
}
