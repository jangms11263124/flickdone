import { NETWORK_ERROR, isApiError } from '@/lib/api';
import { formatQuantity } from '@/lib/format';
import { RATE_LIMITED_MESSAGE } from '@/features/files/utils/upload-error-message';
import type { Finish, Material } from '../api/catalog-api';
import { finishLabels } from './catalog-label';
import type {
  DraftQuote,
  DraftQuoteItem,
  InterpretResult,
  ItemOptionsPatch,
} from '../api/quotes-api';
import {
  HIGH_PRECISION_LABEL,
  HIGH_PRECISION_MM,
  fitToMaterial,
  patchForMaterial,
} from './item-options';

/** 요청 글 길이 한도 (docs/api.md interpret, 서버 interpretSchema) */
export const MAX_INTERPRET_TEXT = 20_000;

type Options = DraftQuoteItem['options'];
export type OptionField = keyof Options;
const OPTION_FIELDS: OptionField[] = [
  'materialCode',
  'quantity',
  'finishCodes',
  'layerHeightMm',
];

/** 제안 · 고친 칸을 가리키는 키. 품목 칸은 item:품목 번호:칸, 희망 수령일은 due */
export const DUE_KEY = 'due';
export const fieldKey = (itemNo: number, field: OptionField) =>
  `item:${itemNo}:${field}`;

/** 두 옵션 값이 같은지. 후처리처럼 목록이면 순서와 상관없이 본다 */
export function sameValue(a: unknown, b: unknown) {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value) => b.includes(value));
  }
  return a === b;
}

/** 보낼 수정이 지금 옵션과 같은지 (보내지 않는 칸은 따지지 않는다) */
function matchesOptions(patch: ItemOptionsPatch, options: Options) {
  return OPTION_FIELDS.every(
    (field) =>
      patch[field] === undefined || sameValue(patch[field], options[field]),
  );
}

/** 고객이 바꾼 칸의 키. 보낸 값 중 지금 값과 다른 칸만 센다 (재질을 바꿀 때 그대로 남는 후처리는 고친 칸이 아니다) */
export function editedKeys(
  item: DraftQuoteItem,
  patch: ItemOptionsPatch,
): string[] {
  return OPTION_FIELDS.filter(
    (field) =>
      patch[field] !== undefined &&
      !sameValue(patch[field], item.options[field]),
  ).map((field) => fieldKey(item.itemNo, field));
}

export type Suggestion = {
  key: string;
  /** 희망 수령일 제안이면 null */
  itemNo: number | null;
  field: OptionField | 'requestedDueDate';
  /** 후처리는 코드 목록, 희망 수령일은 YYYY-MM-DD */
  value: string | number | string[];
  /** 함께 바뀔 재질에서 쓸 수 있는지. 못 쓰는 후처리 · 적층 두께는 적용하지 않는다 (기존 후처리를 지우지 않게) */
  usable: boolean;
};

function fitsMaterial(material: Material, suggestion: Suggestion) {
  if (suggestion.field === 'finishCodes') {
    return (suggestion.value as string[]).every((code) =>
      material.finishes.includes(code),
    );
  }
  if (suggestion.field === 'layerHeightMm') {
    return material.layerHeightsMm.includes(suggestion.value as number);
  }
  return true;
}

/**
 * 한 품목의 제안을 정리한다. 이 재질로 바꾸면 고객이 고친 후처리 · 적층 두께가 빠지는 재질 제안은 뺀다.
 * 남은 후처리 · 적층 두께 제안은 함께 바뀔 재질(재질 제안이 있으면 그 재질, 없으면 지금 재질)에서 쓸 수 있는지 본다.
 * 재질을 모르면 서버 검증에 맡긴다
 */
function fitItemSuggestions(
  rows: Suggestion[],
  item: DraftQuoteItem,
  materials: Material[],
  edited: ReadonlySet<string>,
) {
  const materialRow = rows.find((row) => row.field === 'materialCode');
  const suggested = materials.find((m) => m.code === materialRow?.value);
  const fitted =
    suggested &&
    fitToMaterial({ materialCode: suggested.code }, item.options, [suggested]);
  const dropsEdited = (['finishCodes', 'layerHeightMm'] as const).some(
    (field) =>
      fitted?.[field] !== undefined && edited.has(fieldKey(item.itemNo, field)),
  );
  const kept = dropsEdited ? rows.filter((row) => row !== materialRow) : rows;
  const material =
    materialRow && !dropsEdited
      ? suggested
      : materials.find((m) => m.code === item.options.materialCode);
  for (const row of kept) {
    if (material && !fitsMaterial(material, row)) row.usable = false;
  }
  return kept;
}

/**
 * 화면에 보여 줄 제안. 지금 값과 같은 제안(적용했거나 고객이 같은 값을 고름)과 그사이 뺀 품목의 제안은 뺀다.
 * 그래서 저장이 실패해 값이 되돌아가면 제안이 다시 보인다.
 * 해석을 요청한 뒤 고객이 고친 칸(edited)의 제안도 뺀다. 고객이 고른 값을 AI 제안으로 덮지 않는다.
 * 희망 수령일은 고를 수 있는 날짜(minDueDate 이후)만 (DueDateField와 같은 기준)
 */
export function listSuggestions(
  result: InterpretResult,
  quote: DraftQuote,
  state: {
    edited: ReadonlySet<string>;
    materials: Material[];
    minDueDate: string;
  },
): Suggestion[] {
  const suggestions: Suggestion[] = [];
  for (const row of result.items) {
    const item = quote.items.find((i) => i.itemNo === row.itemNo);
    if (!item) continue;
    const rows = OPTION_FIELDS.flatMap((field): Suggestion[] => {
      const value = row.fields[field];
      const key = fieldKey(row.itemNo, field);
      if (
        value === undefined ||
        sameValue(value, item.options[field]) ||
        state.edited.has(key)
      ) {
        return [];
      }
      return [{ key, itemNo: row.itemNo, field, value, usable: true }];
    });
    suggestions.push(
      ...fitItemSuggestions(rows, item, state.materials, state.edited),
    );
  }
  const due = result.common.requestedDueDate;
  if (
    due &&
    due >= state.minDueDate &&
    due !== quote.requestedDueDate &&
    !state.edited.has(DUE_KEY)
  ) {
    suggestions.push({
      key: DUE_KEY,
      itemNo: null,
      field: 'requestedDueDate',
      value: due,
      usable: true,
    });
  }
  return suggestions;
}

export type ApplyPlan = {
  items: { itemNo: number; patch: ItemOptionsPatch }[];
  dueDate?: string;
};

/**
 * 고른 제안을 품목별 수정 요청 하나씩과 희망 수령일로 묶는다.
 * 재질을 바꾸면 새 재질에서 못 쓰는 후처리 · 적층 두께는 뺀다 (재질 카드를 고를 때와 같음)
 */
export function applyPlan(
  suggestions: Suggestion[],
  quote: DraftQuote,
  materials: Material[],
): ApplyPlan {
  const patches = new Map<number, ItemOptionsPatch>();
  let dueDate: string | undefined;
  for (const s of suggestions) {
    if (s.itemNo === null) {
      dueDate = s.value as string;
      continue;
    }
    patches.set(s.itemNo, { ...patches.get(s.itemNo), [s.field]: s.value });
  }
  const items = [...patches].flatMap(([itemNo, patch]) => {
    const item = quote.items.find((i) => i.itemNo === itemNo);
    return item
      ? [{ itemNo, patch: fitToMaterial(patch, item.options, materials) }]
      : [];
  });
  return { items, dueDate };
}

/** 칸 이름 (제안 목록 · 바꾼 칸 안내) */
const FIELD_LABELS: Record<Suggestion['field'], string> = {
  materialCode: '재질',
  quantity: '수량',
  finishCodes: '후처리',
  layerHeightMm: HIGH_PRECISION_LABEL,
  requestedDueDate: '희망 수령일',
};

/** 제안 한 줄: 칸 이름과 보여 줄 값 */
export function describeSuggestion(
  suggestion: Suggestion,
  catalog: { materials: Material[]; finishes: Finish[] } | null,
): { label: string; value: string } {
  const { field, value } = suggestion;
  const label = FIELD_LABELS[field];
  switch (field) {
    case 'materialCode':
      return {
        label,
        value:
          catalog?.materials.find((m) => m.code === value)?.name ?? '추천 재질',
      };
    case 'quantity':
      return { label, value: formatQuantity(Number(value)) };
    case 'finishCodes': {
      const codes = value as string[];
      // 이름을 못 찾으면 코드 대신 대체 문구 (catalog-label.ts)
      const names = finishLabels(
        codes.map(
          (code) => catalog?.finishes.find((f) => f.code === code)?.name,
        ),
        '추천 후처리',
      );
      return {
        label,
        value: names.length > 0 ? names.join(' · ') : '기본 후처리만',
      };
    }
    case 'layerHeightMm':
      return {
        label,
        value: value === HIGH_PRECISION_MM ? '사용' : '사용 안 함',
      };
    case 'requestedDueDate':
      return { label, value: String(value) };
  }
}

/** 한 번의 "제안대로 바꾸기": 바꾼 값과 바꾸기 전 값 (되돌리기용) */
export type AppliedChange = {
  items: {
    itemNo: number;
    patch: ItemOptionsPatch;
    before: ItemOptionsPatch;
  }[];
  dueDate?: { value: string; before: string | null };
};

/** 바꾸기 계획에 바꾸기 전 값을 붙인다 */
export function appliedChange(
  plan: ApplyPlan,
  quote: DraftQuote,
): AppliedChange {
  const items = plan.items.flatMap(({ itemNo, patch }) => {
    const item = quote.items.find((i) => i.itemNo === itemNo);
    if (!item) return [];
    const before: ItemOptionsPatch = {};
    for (const field of OPTION_FIELDS) {
      if (patch[field] !== undefined) {
        Object.assign(before, { [field]: item.options[field] });
      }
    }
    return [{ itemNo, patch, before }];
  });
  return plan.dueDate
    ? {
        items,
        dueDate: { value: plan.dueDate, before: quote.requestedDueDate },
      }
    : { items };
}

/** 바꾼 값이 아직 화면에 그대로인지. 저장이 실패해 되돌아갔거나 그 뒤에 고객이 고쳤으면 아니다 */
export function isStillApplied(change: AppliedChange, quote: DraftQuote) {
  const itemsKept = change.items.every(({ itemNo, patch }) => {
    const item = quote.items.find((i) => i.itemNo === itemNo);
    return item !== undefined && matchesOptions(patch, item.options);
  });
  return (
    itemsKept &&
    (!change.dueDate || quote.requestedDueDate === change.dueDate.value)
  );
}

/** 받침이 있으면 '을', 없으면 '를' */
function objectParticle(word: string) {
  const code = (word.codePointAt(word.length - 1) ?? 0) - 0xac00;
  return code >= 0 && code < 11172 && code % 28 !== 0 ? '을' : '를';
}

/** 바꾼 칸 안내: "희망 수령일 · 재질 · 수량을 바꿨어요" (제안 목록과 같은 순서) */
export function appliedMessage(change: AppliedChange) {
  const fields = new Set(
    change.items.flatMap(({ patch }) =>
      OPTION_FIELDS.filter((field) => patch[field] !== undefined),
    ),
  );
  const labels = [
    ...(change.dueDate ? [FIELD_LABELS.requestedDueDate] : []),
    ...OPTION_FIELDS.filter((field) => fields.has(field)).map(
      (field) => FIELD_LABELS[field],
    ),
  ].join(' · ');
  return labels ? `${labels}${objectParticle(labels)} 바꿨어요` : '바꿨어요';
}

export type AskChoice = {
  label: string;
  /** 고르면 보낼 품목 수정 (재질 · 모순 선택지) */
  patch?: ItemOptionsPatch;
  /** 고르면 저장할 희망 수령일 (날짜가 엇갈릴 때) */
  dueDate?: string;
  selected: boolean;
};

/** 되물음 하나. 누락(missing) · 모순(conflicts) · 그 밖의 질문(questions) */
export type Ask = {
  key: string;
  /** 견적 전체에 대한 물음이면 null */
  itemNo: number | null;
  message: string;
  choices: AskChoice[];
  /** 선택지 대신 물음 바로 아래에 두는 칸. 'quantity'면 수량 칸 (docs/screens.md 5장 103번) */
  input?: 'quantity';
  /** 다시 해석할 때 보낼 답. 고른 선택지나 채운 칸으로 만들고, 아직 답하지 않았으면 null */
  answer: string | null;
};

/** 입력창에 글로만 답할 물음: 선택지도 칸도 없다 */
export function needsTextAnswer(ask: Ask) {
  return ask.choices.length === 0 && ask.input === undefined;
}

/**
 * 글로 답할 물음이 하나뿐이면 입력창 안 글을 그 물음으로 바꾼다 (docs/screens.md 5장 104번).
 * 서버 물음 끝의 마침표는 입력창 안 글 모양에 맞춰 뺀다. 둘 이상이거나 없으면 null
 */
export function textAskPlaceholder(asks: readonly Ask[]): string | null {
  const texts = asks.filter(needsTextAnswer);
  if (texts.length !== 1) return null;
  return texts[0].message.trim().replace(/\.$/, '');
}

// 서버가 누락(missing)마다 만드는 질문 (backend intake-diagnostics)
const MISSING_QUESTION = /^(\d+)번 품목의 (재질|수량)을 알려 ?주세요\.?$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
// 서버가 재질 조건을 다시 확인하라고 할 때의 모순 칸 (backend intake-diagnostics addIssueConflict)
const MATERIAL_ISSUE = 'material';
// 사양서에 적힌 치수가 파일 크기와 다를 때의 모순 칸. 고객이 답할 물음이 아니라 운영자가 확인한다
// (docs/api.md 5장 interpret 문서 치수, docs/screens.md 5장 65번)
const DIMENSIONS_ISSUE = 'dimensions';

/**
 * 누락 물음으로 따로 보이는 질문인지. 파일 이름을 붙인 물음과 겹치지 않게 뺀다.
 * 되살린 결과처럼 그 누락이 없으면 받은 질문 그대로 보인다
 */
function coveredByMissing(
  question: string,
  missing: InterpretResult['missing'],
) {
  const match = MISSING_QUESTION.exec(question);
  if (!match) return false;
  const field = match[2] === '재질' ? 'materialCode' : 'quantity';
  return missing.some(
    (m) => m.itemNo === Number(match[1]) && m.field === field,
  );
}

/**
 * 되물음 목록. 재질 누락은 재질을, 모순은 서버가 준 선택지를 고르게 한다.
 * 칸을 채우면(재질 · 수량) 그 값이 답이 되고, 선택지가 없는 물음은 직접 답한다.
 * 고른 선택지(chosen)는 지금 값과 같을 때만 답으로 친다 (저장이 실패했거나 그 뒤에 고쳤으면 답이 아니다)
 */
export function buildAsks(
  result: InterpretResult,
  quote: DraftQuote,
  materials: Material[],
  chosen: ReadonlyMap<string, string>,
): Ask[] {
  const asks: Ask[] = [];
  for (const missing of result.missing) {
    const item = quote.items.find((i) => i.itemNo === missing.itemNo);
    if (!item) continue;
    const name = item.file.name;
    const key = `missing:${item.itemNo}:${missing.field}`;
    if (missing.field === 'materialCode') {
      const current = materials.find(
        (m) => m.code === item.options.materialCode,
      );
      asks.push({
        key,
        itemNo: item.itemNo,
        message: '재질을 골라주세요',
        choices: materials.map((m) => ({
          label: m.name,
          patch: patchForMaterial(m, item.options),
          selected: m.code === item.options.materialCode,
        })),
        answer: current ? `${name} 재질: ${current.name}` : null,
      });
    } else {
      const { quantity } = item.options;
      asks.push({
        key,
        itemNo: item.itemNo,
        message: '수량을 적어주세요',
        choices: [],
        input: 'quantity',
        answer: quantity ? `${name} 수량: ${formatQuantity(quantity)}` : null,
      });
    }
  }

  result.conflicts.forEach((conflict, index) => {
    // 치수 모순은 물음이 아니라 안내로 보인다 (interpretNotice)
    if (conflict.field === DIMENSIONS_ISSUE) return;
    const item =
      conflict.itemNo === undefined
        ? undefined
        : quote.items.find((i) => i.itemNo === conflict.itemNo);
    if (conflict.itemNo !== undefined && !item) return;
    const key = `conflict:${index}`;
    const picked = chosen.get(key);
    const dates =
      conflict.field === 'requestedDueDate'
        ? conflict.options.filter((option) => ISO_DATE.test(option))
        : [];
    let choices: AskChoice[];
    if (conflict.choices.length > 0) {
      choices = conflict.choices.map((choice) => {
        const patch =
          item && fitToMaterial(choice.fields, item.options, materials);
        return {
          label: choice.label,
          patch,
          selected:
            picked === choice.label &&
            (!item || !patch || matchesOptions(patch, item.options)),
        };
      });
    } else if (conflict.field === MATERIAL_ISSUE && item) {
      // 재질이 애매하다는 물음(서버 선택지 없음)은 재질 이름으로 고르게 한다 (docs/screens.md 5장 47번)
      choices = materials.map((m) => ({
        label: m.name,
        patch: patchForMaterial(m, item.options),
        selected: picked === m.name && m.code === item.options.materialCode,
      }));
    } else {
      choices = dates.map((date) => ({
        label: date,
        dueDate: date,
        selected: picked === date && quote.requestedDueDate === date,
      }));
    }
    const subject = item
      ? item.file.name
      : conflict.field === 'requestedDueDate'
        ? '희망 수령일'
        : null;
    const answered = choices.find((choice) => choice.selected);
    asks.push({
      key,
      itemNo: conflict.itemNo ?? null,
      message: conflict.message,
      choices,
      answer: answered
        ? `${subject ? `${subject}: ` : ''}${answered.label}`
        : null,
    });
  });

  const covered = new Set(result.conflicts.map((c) => c.message));
  result.questions.forEach((question, index) => {
    if (covered.has(question) || coveredByMissing(question, result.missing)) {
      return;
    }
    asks.push({
      key: `question:${index}`,
      itemNo: null,
      message: question,
      choices: [],
      answer: null,
    });
  });

  // 같은 품목의 물음은 붙여서, 품목 순서대로 보여 준다
  const order = (itemNo: number | null) =>
    itemNo === null
      ? Number.MAX_SAFE_INTEGER
      : quote.items.findIndex((i) => i.itemNo === itemNo);
  return asks.sort((a, b) => order(a.itemNo) - order(b.itemNo));
}

/** 다시 해석할 때 보낼 답: 답한 물음 한 줄씩, 그 뒤에 직접 쓴 답 */
export function answerText(asks: Ask[], freeText: string) {
  return [
    ...asks.flatMap((ask) => (ask.answer ? [ask.answer] : [])),
    freeText.trim(),
  ]
    .filter(Boolean)
    .join('\n');
}

/** 해석 결과 안내. 모두 고객이 알고 진행해야 하는 것이라 경고색으로 보인다 */
export type InterpretNotice = {
  title: string;
  body?: string;
};

/**
 * 해석 결과 안내. 회차 한도 · 판이 바뀜(stale) · 해석 실패는 직접 고르기를, 검토 표시는 운영자 확인을 알린다
 * (docs/api.md interpret 응답의 manualInputRequired · stale · roundLimitReached · needsReview).
 * AI 대화 탭에 보이므로 고를 곳은 '제작 조건' 탭이라고 쓴다 (docs/screens.md 5장 34 · 46번).
 * 아래 바가 운영자 확인 안내를 보이는 중이면(reviewShown) 같은 말을 두 번 보이지 않게 검토 안내는 뺀다.
 * 회차를 다 써 다시 보낼 수 없으면(canResend false) 제작 조건 탭에서 고르라고만 한다
 */
export function interpretNotice(
  result: InterpretResult,
  {
    reviewShown = false,
    canResend = true,
  }: { reviewShown?: boolean; canResend?: boolean } = {},
): InterpretNotice | null {
  // 회차를 다 써 입력창이 막혔으면 다시 보내라고 하지 않는다 (docs/screens.md 5장 49번)
  const retryBody = canResend
    ? '글을 다시 보내거나 ‘제작 조건’ 탭에서 골라주세요.'
    : '‘제작 조건’ 탭에서 골라주세요.';
  if (result.roundLimitReached) {
    // 한도에 닿아도 서버는 키워드 · 사양서가 없으면 검토를 켜지 않으므로, 켜졌을 때만 운영자 확인을 알린다
    return {
      title: 'AI 제안은 여기까지예요.',
      body: result.needsReview
        ? '남은 칸은 ‘제작 조건’ 탭에서 골라주세요. 견적을 받으면 운영자가 한 번 더 확인해요.'
        : '남은 칸은 ‘제작 조건’ 탭에서 골라주세요.',
    };
  }
  if (result.stale) {
    return {
      title: '해석하는 동안 조건이 바뀌었어요.',
      body: retryBody,
    };
  }
  if (result.manualInputRequired) {
    return {
      title: 'AI가 요청을 해석하지 못했어요.',
      body: retryBody,
    };
  }
  // 붙인 사양서를 읽지 못하면 글만 해석하고 운영자가 사양서를 확인한다 (docs/api.md 5장 interpret specUnreviewed)
  if (result.specUnreviewed) {
    return {
      title: '사양서를 읽지 못했어요.',
      body: '견적을 받으면 운영자가 사양서를 확인해요.',
    };
  }
  // 사양서 치수가 파일 크기와 다르면 회차와 상관없이 운영자가 확인한다 (측정값 · 견적은 바뀌지 않는다)
  if (result.conflicts.some((c) => c.field === DIMENSIONS_ISSUE)) {
    return {
      title: '사양서 치수와 파일 크기가 달라요.',
      body: '견적을 받으면 운영자가 확인해요.',
    };
  }
  // 아래 바의 견적 받기 전 안내(FinalizeStatus)와 같은 말 · 같은 경고색
  if (result.needsReview && !reviewShown) {
    return { title: '이대로 받으면 운영자 확인이 필요해요' };
  }
  return null;
}

/** 해석 요청 실패를 고객 문구로 (docs/api.md interpret 에러) */
export function interpretErrorMessage(error: unknown) {
  if (!isApiError(error)) {
    return 'AI 제안을 받지 못했어요. 잠시 후 다시 시도해주세요.';
  }
  switch (error.code) {
    case 'INTERPRET_IN_PROGRESS':
      return 'AI가 아직 요청 글을 읽고 있어요. 잠시 후 다시 시도해주세요.';
    case 'RATE_LIMITED':
      return RATE_LIMITED_MESSAGE;
    case 'AI_POLICY_NOT_CONFIGURED':
      return '지금은 AI 제안을 쓸 수 없어요. 조건을 직접 골라주세요.';
    case 'QUOTE_NOT_EDITABLE':
      return '이미 견적을 받은 요청이에요. 견적서로 이동할게요.';
    case 'VALIDATION_FAILED':
      return '요청 글을 확인해주세요.';
    case NETWORK_ERROR:
      return '서버에 연결할 수 없어요. 연결을 확인하고 다시 시도해주세요.';
    default:
      return 'AI 제안을 받지 못했어요. 잠시 후 다시 시도해주세요.';
  }
}
