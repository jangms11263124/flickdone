import { chooseBuildOrientation } from '../dfm/build-orientation';
import type { MeasuredOrientation } from '../dfm/dfm.schema';
import { HttpStatus } from '@nestjs/common';
import Decimal from 'decimal.js';
import { ApiError } from '../common/api-error';
import { dfmVerdict } from '../db/schema';
import { expectedDueDate } from '../orders/order-creation.service';
import type { PolicySnapshot } from '../policy/policy.schema';
import { minimumOrder } from './minimum-order';

/**
 * 견적 금액 계산 엔진 (docs/pricing-formula.md 2장). DB를 읽지 않는 순수 함수.
 * 금액은 모두 Decimal, 반올림은 0.5 이상 올림. 기대 결과는 docs/pricing-fixtures.json
 */
const D = Decimal.clone({ rounding: Decimal.ROUND_HALF_UP });
type Num = Decimal.Value;
export type DfmVerdict = (typeof dfmVerdict.enumValues)[number];
export type LineReviewCode = 'DFM_FAIL' | 'QUANTITY_LIMIT';

/** RAG 후보 1건 = 같은 재질 출력 이력 행 + 유사도 (print_history 컬럼 그대로) */
export type RagHistory = {
  historyId: string;
  similarity: Num;
  predictedPrintSeconds: Num;
  actualPrintSeconds: Num;
  predictedMaterialMm3: Num;
  actualMaterialMm3: Num;
  defect: boolean;
};

export type LineInput = {
  itemNo: number;
  /** mesh_analyses 값 그대로 (mm·mm²·mm³, 원본 방향 기준) */
  geometry: {
    bboxXMm: Num;
    bboxYMm: Num;
    bboxZMm: Num;
    volumeMm3: Num;
    surfaceAreaMm2: Num;
    overhangRatio: Num;
    orientations?: readonly MeasuredOrientation[]; // 실제 6방향 측정이 있으면 선택 방향의 오버행도 적용
  };
  materialCode: string;
  layerHeightMm?: Num; // 생략 시 장비 기본값
  quantity: number;
  finishCodes: readonly string[]; // 고객이 고른 것. 필수 후공정은 엔진이 넣음
  /** BUILD_VOLUME을 뺀 DFM 규칙 종합 판정 (분석 쪽). BUILD_VOLUME은 엔진이 방향을 정하며 판정 */
  dfmVerdict: DfmVerdict;
  /** false면 DFM 검증을 끈 견적이라 BUILD_VOLUME을 판정 · 검토 사유에 넣지 않는다. 없으면 켜짐 */
  dfmCheckEnabled?: boolean;
  ragMatches: RagHistory[];
};

export type QuoteInput = {
  quoteDate: string; // 견적일 (KST, YYYY-MM-DD)
  requestedDueDate: string | null;
  items: LineInput[];
};

const won = (v: Decimal) => v.toDecimalPlaces(0).toNumber();
const dp4 = (v: Decimal) => v.toDecimalPlaces(4).toNumber();
const sum = (values: Num[]) =>
  values.reduce<Decimal>((s, v) => s.plus(v), new D(0));
const VERDICTS = dfmVerdict.enumValues; // PASS < WARN < FAIL
const worst = (a: DfmVerdict, b: DfmVerdict) =>
  VERDICTS.indexOf(a) >= VERDICTS.indexOf(b) ? a : b;

function invalid(itemNo: number, message: string, code = 'VALIDATION_FAILED') {
  return new ApiError(HttpStatus.BAD_REQUEST, code, message, { itemNo });
}

/** 5번 RAG 계수: 불량·유사도 0 이하를 뺀 유사도 가중 평균 → [min, max]로 자르고 소수 4자리 */
function ragFactors(policy: PolicySnapshot, matches: RagHistory[]) {
  const { clamp_min, clamp_max, default_when_no_match } = policy.settings.RAG;
  const rows = matches.map((m) => ({
    m,
    time: new D(m.actualPrintSeconds).div(m.predictedPrintSeconds),
    material: new D(m.actualMaterialMm3).div(m.predictedMaterialMm3),
    // 형상 벡터가 표준화 값이라 코사인 유사도가 0 이하일 수 있다
    excluded: m.defect || new D(m.similarity).lte(0),
  }));
  const used = rows.filter((r) => !r.excluded);
  const weight = sum(used.map((r) => r.m.similarity));
  const factor = (pick: (r: (typeof rows)[number]) => Decimal) => {
    if (used.length === 0)
      return {
        raw: null,
        value: new D(default_when_no_match),
        boundary: false,
      };
    const raw = sum(used.map((r) => new D(r.m.similarity).times(pick(r)))).div(
      weight,
    );
    return {
      raw,
      value: D.max(clamp_min, D.min(clamp_max, raw)).toDecimalPlaces(4),
      // 자르기·반올림 전 값이 경계와 같아도 해당
      boundary: raw.lte(clamp_min) || raw.gte(clamp_max),
    };
  };
  const time = factor((r) => r.time);
  const material = factor((r) => r.material);
  return {
    matches: rows.map((r) => ({
      historyId: r.m.historyId,
      similarity: new D(r.m.similarity).toNumber(),
      timeRatio: dp4(r.time),
      materialRatio: dp4(r.material),
      excluded: r.excluded,
    })),
    timeFactorRaw: time.raw && dp4(time.raw),
    materialFactorRaw: material.raw && dp4(material.raw),
    timeFactor: time.value,
    materialFactor: material.value,
    boundary: time.boundary || material.boundary,
  };
}

/** 품목에 붙는 후공정 = 고른 것 + 필수 (활성만). 수동 단가 품목도 같은 규칙 (ERD 4.15) */
export function appliedFinishes(
  policy: PolicySnapshot,
  finishCodes: readonly string[],
) {
  return policy.finishes.filter(
    (f) => f.active && (f.required || finishCodes.includes(f.code)),
  );
}

/** 품목 1개 (공식 1~14번) */
export function calculateLine(
  policy: PolicySnapshot,
  quoteDate: string,
  input: LineInput,
) {
  const { itemNo, geometry: g, quantity } = input;
  const { PRICING, REVIEW, CALENDAR } = policy.settings;
  const machine = policy.machineProfiles.find(
    (m) => m.active && m.code === PRICING.default_machine_code,
  );
  if (!machine) throw new Error('정책에 활성 기본 장비가 없습니다.');
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10000)
    throw invalid(itemNo, '수량은 1~10,000개입니다.');
  const material = policy.materials.find(
    (m) => m.active && m.code === input.materialCode,
  );
  if (!material) throw invalid(itemNo, '선택할 수 없는 재질입니다.');
  const layerHeight = new D(
    input.layerHeightMm ?? machine.defaultLayerHeightMm,
  );
  const secPerLayer = material.secPerLayer[layerHeight.toFixed(2)];
  if (secPerLayer === undefined)
    throw invalid(itemNo, '재질이 지원하지 않는 레이어 두께입니다.');
  for (const code of input.finishCodes) {
    if (!policy.finishes.some((f) => f.active && f.code === code))
      throw invalid(itemNo, '선택할 수 없는 후공정입니다.');
    if (!material.finishesAllowed.includes(code))
      throw invalid(
        itemNo,
        '재질과 함께 고를 수 없는 후공정입니다.',
        'MATERIAL_FINISH_INCOMPATIBLE',
      );
  }
  const finishes = appliedFinishes(policy, input.finishCodes);

  // 1~4 방향·출력시간·적재·판 수
  const o = chooseBuildOrientation(
    { x: new D(g.bboxXMm), y: new D(g.bboxYMm), z: new D(g.bboxZMm) },
    machine,
    g.orientations,
  );
  const layers = o.h.div(layerHeight); // 올림하지 않음 (0장 15번)
  const plateSeconds = layers.times(secPerLayer).plus(machine.setupSeconds);
  const gap = PRICING.nesting_gap_mm;
  const perPlate = D.max(
    1,
    new D(machine.buildXMm * machine.buildYMm)
      .div(o.w.plus(gap).times(o.d.plus(gap)))
      .floor(),
  );
  const plates = new D(quantity).div(perPlate).ceil();

  // 5~8 재료비·장비비·후공정비
  const rag = ragFactors(policy, input.ragMatches);
  const withSupport = new D(material.supportFactor).plus(1);
  const resinPerUnitMm3 = new D(g.volumeMm3).times(withSupport);
  const resinTotalMm3 = resinPerUnitMm3.times(quantity);
  const materialCostBeforeRag = new D(g.volumeMm3)
    .div(1000)
    .times(withSupport)
    .times(material.pricePerCm3Krw);
  const machineCostBeforeRag = plates
    .times(plateSeconds)
    .times(machine.hourlyRateKrw)
    .div(3600 * quantity);
  const materialCost = won(materialCostBeforeRag.times(rag.materialFactor));
  const machineCost = won(machineCostBeforeRag.times(rag.timeFactor));
  const surfaceCm2 = new D(g.surfaceAreaMm2).div(100);
  const perUnit = finishes
    .filter((f) => f.pricingType === 'PER_SURFACE')
    .map((f) => ({
      code: f.code,
      amount: won(
        surfaceCm2
          .times(f.krwPerCm2)
          .times(
            new D(o.overhangRatio ?? g.overhangRatio)
              .times(f.overhangMultiplier - 1)
              .plus(1),
          ),
      ),
    }));
  const perLine = finishes
    .filter((f) => f.pricingType === 'PER_ITEM')
    .map((f) => ({ code: f.code, amount: f.baseKrw }));
  const finishCost = sum(perUnit.map((f) => f.amount)).toNumber();
  const lineFixedCost = sum(perLine.map((f) => f.amount)).toNumber();

  // 9~12 원가·마진·할인·품목 합계 (품목당 후공정비는 마진·할인 없이 더함, B5)
  const cost = materialCost + machineCost + finishCost;
  const margin = won(new D(cost).times(PRICING.margin_rate));
  const unitPrice = cost + margin;
  const discountRate = PRICING.quantity_discounts.reduce(
    (best, d) =>
      d.min_qty <= quantity && d.min_qty >= best.min_qty ? d : best,
    { min_qty: 0, rate: 1 },
  ).rate;
  const lineTotal =
    won(new D(unitPrice).times(quantity).times(discountRate)) + lineFixedCost;
  const vat = won(new D(lineTotal).times(PRICING.vat_rate));

  // 13~14 납기·검토 사유
  const leadTimeBusinessDays =
    PRICING.standard_lead_time_business_days +
    finishes.reduce((s, f) => s + f.leadTimeAddDays, 0);
  // DFM 검증을 끄면(관리자 마스터 모드) 고른 방향의 장비 크기 판정도 검토 사유로 쓰지 않는다
  const verdict =
    input.dfmCheckEnabled === false
      ? input.dfmVerdict
      : worst(input.dfmVerdict, o.buildVolume);
  const reviewReasons: LineReviewCode[] = [];
  if (verdict === 'FAIL') reviewReasons.push('DFM_FAIL');
  if (
    quantity >= REVIEW.item_quantity_gte ||
    resinTotalMm3.gt(REVIEW.resin_tank_mm3)
  )
    reviewReasons.push('QUANTITY_LIMIT');
  // 출력 이력 보정이 경계(0.8 · 1.5)에 닿아도 자른 계수로 금액을 내고 검토로 보내지 않는다 (2026-11-19 사용자 결정).
  // 경계에 닿았는지는 rag.boundary로 계산 내역에 남는다

  return {
    itemNo,
    orientation: o.code,
    printZMm: o.h.toNumber(),
    buildVolume: o.buildVolume,
    dfmVerdict: verdict,
    layerHeightMm: layerHeight.toNumber(),
    layers: dp4(layers),
    plateSeconds: dp4(plateSeconds),
    perPlate: perPlate.toNumber(),
    plates: plates.toNumber(),
    resinPerUnitMm3: dp4(resinPerUnitMm3),
    resinTotalMm3: dp4(resinTotalMm3),
    rag: {
      ...rag,
      timeFactor: rag.timeFactor.toNumber(),
      materialFactor: rag.materialFactor.toNumber(),
    },
    materialCostBeforeRag: dp4(materialCostBeforeRag),
    machineCostBeforeRag: dp4(machineCostBeforeRag),
    materialCost,
    machineCost,
    finishes: perUnit,
    finishCost,
    lineFinishes: perLine,
    lineFixedCost,
    cost,
    marginRate: PRICING.margin_rate,
    margin,
    unitPrice,
    quantityDiscountRate: discountRate,
    lineTotal,
    vat,
    totalWithVat: lineTotal + vat,
    leadTimeBusinessDays,
    expectedDueDate: expectedDueDate(
      quoteDate,
      leadTimeBusinessDays,
      CALENDAR.holidays,
    ),
    reviewReasons,
  };
}

/** 견적서 1장 (공식 15~17번). 견적 리비전에 저장하고 주문은 이 값을 복사한다 */
export function calculateQuote(policy: PolicySnapshot, input: QuoteInput) {
  if (input.items.length === 0)
    throw new ApiError(
      HttpStatus.BAD_REQUEST,
      'VALIDATION_FAILED',
      '견적 품목이 없습니다.',
    );
  const { REVIEW } = policy.settings;
  const lines = input.items.map((item) =>
    calculateLine(policy, input.quoteDate, item),
  );
  const summary = summarizeQuote(policy, input.quoteDate, lines);
  const reviewReasons: { code: string; itemNo?: number }[] = lines.flatMap(
    (l) => l.reviewReasons.map((code) => ({ code, itemNo: l.itemNo })),
  );
  if (summary.total >= REVIEW.quote_total_krw_gte)
    reviewReasons.push({ code: 'HIGH_AMOUNT' });
  if (
    input.requestedDueDate &&
    input.requestedDueDate < summary.expectedDueDate
  )
    reviewReasons.push({ code: 'DUE_DATE_TOO_SHORT' });

  return {
    lines,
    ...summary,
    reviewReasons,
    reviewReasonCodes: [...new Set(reviewReasons.map((r) => r.code))],
  };
}

/** 견적서 합계 (공식 15~17번). 품목 합계·납기만 보므로 수동 단가 품목도 같이 더한다 (ERD 4.15) */
export function summarizeQuote(
  policy: PolicySnapshot,
  quoteDate: string,
  lines: readonly { lineTotal: number; leadTimeBusinessDays: number }[],
) {
  if (lines.length === 0) throw new Error('합계를 낼 품목이 없습니다.');
  const { PRICING, CALENDAR } = policy.settings;
  const itemsTotal = sum(lines.map((l) => l.lineTotal)).toNumber();
  // 100원 반올림은 견적 합계에서 1번만 (A6)
  const total = new D(itemsTotal)
    .div(PRICING.rounding_unit_krw)
    .toDecimalPlaces(0)
    .times(PRICING.rounding_unit_krw)
    .toNumber();
  const vat = won(new D(total).times(PRICING.vat_rate));
  const leadTimeBusinessDays = Math.max(
    ...lines.map((l) => l.leadTimeBusinessDays),
  );
  const totalWithVat = total + vat;
  return {
    itemsTotal,
    total,
    ...minimumOrder(PRICING.minimum_order_krw, totalWithVat),
    vatRate: PRICING.vat_rate,
    vat,
    totalWithVat,
    leadTimeBusinessDays,
    expectedDueDate: expectedDueDate(
      quoteDate,
      leadTimeBusinessDays,
      CALENDAR.holidays,
    ),
  };
}
