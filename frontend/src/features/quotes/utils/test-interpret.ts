// 테스트용 AI 해석 고정 데이터: 품목 둘인 DRAFT 견적, 재질 · 후공정 목록, 해석 결과, 견적 조회 응답의 마지막 해석 회차
import type { Finish, Material } from '../api/catalog-api';
import type {
  DraftQuote,
  InterpretResult,
  QuoteInterpretation,
} from '../api/quotes-api';

export const materials: Material[] = [
  {
    code: 'STD_GREY',
    name: '스탠다드 그레이',
    minWallMm: 0.6,
    layerHeightsMm: [0.1, 0.05],
    finishes: ['SANDING', 'PAINTING'],
  },
  {
    code: 'STD_WHITE',
    name: '스탠다드 화이트',
    minWallMm: 0.6,
    layerHeightsMm: [0.1, 0.05],
    finishes: ['SANDING', 'PAINTING'],
  },
  {
    code: 'TOUGH',
    name: '고강도(Tough)',
    minWallMm: 0.8,
    layerHeightsMm: [0.1],
    finishes: ['SANDING'],
  },
  {
    code: 'CLEAR',
    name: '투명',
    minWallMm: 0.6,
    layerHeightsMm: [0.1, 0.05],
    finishes: ['SANDING', 'CLEAR_COAT'],
  },
];

export const finishes: Finish[] = [
  { code: 'BASIC', name: '세척 · 경화', required: true, leadTimeAddDays: 0 },
  { code: 'SANDING', name: '연마', required: false, leadTimeAddDays: 1 },
  { code: 'PAINTING', name: '도색', required: false, leadTimeAddDays: 2 },
  {
    code: 'CLEAR_COAT',
    name: '투명 코팅',
    required: false,
    leadTimeAddDays: 1,
  },
];

export const catalog = { materials, finishes };

/** 1번은 재질 · 수량을 고른 품목, 2번은 아무것도 고르지 않은 품목 */
export function draftQuote(): DraftQuote {
  return {
    quoteNo: 'Q-1',
    status: 'DRAFT',
    requestText: null,
    customerNote: null,
    requestedDueDate: null,
    needsReview: false,
    baseVersion: 'v1',
    specFile: null,
    interpretation: null,
    items: [
      {
        itemNo: 1,
        file: { fileId: 'fil_1', name: 'bracket.stl' },
        draftOptions: null,
        options: {
          materialCode: 'STD_GREY',
          quantity: 2,
          finishCodes: ['PAINTING'],
          layerHeightMm: 0.05,
        },
      },
      {
        itemNo: 2,
        file: { fileId: 'fil_2', name: 'lid.stl' },
        draftOptions: null,
        options: {
          materialCode: null,
          quantity: null,
          finishCodes: [],
          layerHeightMm: null,
        },
      },
    ],
  };
}

/** 제안 · 되물음이 없는 해석 결과. overrides로 필요한 칸만 채운다 */
export function interpretResult(
  overrides: Partial<InterpretResult> = {},
): InterpretResult {
  return {
    items: [],
    common: { evidence: {} },
    missing: [],
    conflicts: [],
    questions: [],
    flaggedKeywords: [],
    unboundCandidates: [],
    manualInputRequired: false,
    needsReview: false,
    needs_review: false,
    round: 1,
    baseVersion: 'v1',
    specUnreviewed: false,
    ...overrides,
  };
}

/** 견적 조회 응답의 마지막 해석 회차: 1회차가 지금 판(v1)으로 끝났고 질문이 없다. overrides로 필요한 칸만 채운다 */
export function interpretation(
  overrides: Partial<QuoteInterpretation> = {},
): QuoteInterpretation {
  return {
    round: 1,
    maxRounds: 2,
    questions: [],
    manualInputRequired: false,
    stale: false,
    baseVersion: 'v1',
    inProgress: false,
    roundLimitReached: false,
    ...overrides,
  };
}

/** 마지막 해석 회차가 붙은 DRAFT 견적 (새로고침 뒤 불러온 견적) */
export function draftWith(saved: QuoteInterpretation | null): DraftQuote {
  return { ...draftQuote(), interpretation: saved };
}

/** 고를 수 있는 먼 날짜 (내일 이후) */
export const FUTURE_DATE = '2099-11-06';
