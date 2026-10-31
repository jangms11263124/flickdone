import { NETWORK_ERROR, isApiError } from '@/lib/api';
import { formatQuantity } from '@/lib/format';
import { RATE_LIMITED_MESSAGE } from '@/features/files/utils/upload-error-message';
import type { Finish, Material } from '../api/catalog-api';
import type {
  DraftQuote,
  DraftQuoteItem,
  InterpretResult,
  ItemOptionsPatch,
} from '../api/quotes-api';
import {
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
// 근거(evidence)의 키는 서버가 옵션 이름으로 바꿔 주지만 적층 두께는 AI가 쓴 이름 그대로 온다
const EVIDENCE_ALIASES: Partial<Record<OptionField, string>> = {
  layerHeightMm: 'layer_height_mm',
};

/** 제안 · 고친 칸을 가리키는 키. 품목 칸은 item:품목 번호:칸, 희망 수령일은 due */
export const DUE_KEY = 'due';
export const fieldKey = (itemNo: number, field: OptionField) =>
  `item:${itemNo}:${field}`;

function sameValue(a: unknown, b: unknown) {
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

/**
 * 제안을 한꺼번에 적용하지 않는 까닭.
 * - edited: 해석을 요청한 뒤 고객이 고친 칸 → 칸마다 적용
 * - dropsEdited: 이 재질로 바꾸면 고객이 고친 후처리 · 적층 두께가 빠짐 → 칸마다 적용
 * - unusable: 함께 바뀔 재질에서 쓸 수 없는 후처리 · 적층 두께 → 적용하지 않음 (기존 후처리를 지우지 않게)
 */
export type SuggestionHold = 'edited' | 'dropsEdited' | 'unusable';

export type Suggestion = {
  key: string;
  /** 희망 수령일 제안이면 null */
  itemNo: number | null;
  field: OptionField | 'requestedDueDate';
  /** 후처리는 코드 목록, 희망 수령일은 YYYY-MM-DD */
  value: string | number | string[];
  /** 요청 글에서 찾은 근거 (예: "매끈하게") */
  evidence?: string;
  /** 한꺼번에 적용하지 않는 까닭. 없으면 null */
  hold: SuggestionHold | null;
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
 * 한 품목의 제안에 hold를 붙인다. 한꺼번에 적용하는 제안은 같이 적용할 재질 제안(있으면)에,
 * 칸마다 적용하는 제안은 지금 재질에 맞는지 본다. 재질을 모르면 서버 검증에 맡긴다
 */
function holdItemSuggestions(
  rows: Suggestion[],
  item: DraftQuoteItem,
  materials: Material[],
  edited: ReadonlySet<string>,
) {
  const current = materials.find((m) => m.code === item.options.materialCode);
  const materialRow = rows.find((row) => row.field === 'materialCode');
  const suggested = materials.find((m) => m.code === materialRow?.value);
  if (materialRow?.hold === null && suggested) {
    const fitted = fitToMaterial(
      { materialCode: suggested.code },
      item.options,
      [suggested],
    );
    const dropsEdited = (['finishCodes', 'layerHeightMm'] as const).some(
      (field) =>
        fitted[field] !== undefined && edited.has(fieldKey(item.itemNo, field)),
    );
    if (dropsEdited) materialRow.hold = 'dropsEdited';
  }
  const materialApplied = materialRow?.hold === null;
  for (const row of rows) {
    const material = row.hold === null && materialApplied ? suggested : current;
    if (material && !fitsMaterial(material, row)) row.hold = 'unusable';
  }
  return rows;
}

/**
 * 화면에 보여 줄 제안. 지금 값과 같은 제안(적용했거나 고객이 같은 값을 고름)과 그사이 뺀 품목의 제안은 뺀다.
 * 그래서 저장이 실패해 값이 되돌아가면 제안이 다시 보인다.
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
      if (value === undefined || sameValue(value, item.options[field])) {
        return [];
      }
      const key = fieldKey(row.itemNo, field);
      const alias = EVIDENCE_ALIASES[field];
      return [
        {
          key,
          itemNo: row.itemNo,
          field,
          value,
          evidence: (
            row.evidence[field] ?? (alias ? row.evidence[alias] : undefined)
          )?.quote,
          hold: state.edited.has(key) ? 'edited' : null,
        },
      ];
    });
    suggestions.push(
      ...holdItemSuggestions(rows, item, state.materials, state.edited),
    );
  }
  const due = result.common.requestedDueDate;
  if (due && due >= state.minDueDate && due !== quote.requestedDueDate) {
    suggestions.push({
      key: DUE_KEY,
      itemNo: null,
      field: 'requestedDueDate',
      value: due,
      evidence: result.common.evidence.requestedDueDate?.quote,
      hold: state.edited.has(DUE_KEY) ? 'edited' : null,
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

/** 제안 한 줄: 칸 이름과 보여 줄 값 */
export function describeSuggestion(
  suggestion: Suggestion,
  catalog: { materials: Material[]; finishes: Finish[] } | null,
): { label: string; value: string } {
  const { field, value } = suggestion;
  switch (field) {
    case 'materialCode':
      return {
        label: '재질',
        value:
          catalog?.materials.find((m) => m.code === value)?.name ??
          String(value),
      };
    case 'quantity':
      return { label: '수량', value: formatQuantity(Number(value)) };
    case 'finishCodes': {
      const codes = value as string[];
      const names = codes.map(
        (code) => catalog?.finishes.find((f) => f.code === code)?.name ?? code,
      );
      return {
        label: '후처리',
        value: names.length > 0 ? names.join(' · ') : '기본 후처리만',
      };
    }
    case 'layerHeightMm':
      return {
        label: '적층 두께',
        value:
          value === HIGH_PRECISION_MM ? `고정밀 (${value}mm)` : `${value}mm`,
      };
    case 'requestedDueDate':
      return { label: '희망 수령일', value: String(value) };
  }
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
  /** 다시 해석할 때 보낼 답. 고른 선택지나 채운 칸으로 만들고, 아직 답하지 않았으면 null */
  answer: string | null;
};

// 서버가 누락(missing)마다 만드는 질문. 파일 이름을 붙인 물음으로 따로 보여 주므로 겹치지 않게 뺀다 (backend intake-diagnostics)
const MISSING_QUESTION = /^\d+번 품목의 (재질|수량)을 알려 ?주세요\.?$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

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
        answer: quantity ? `${name} 수량: ${formatQuantity(quantity)}` : null,
      });
    }
  }

  result.conflicts.forEach((conflict, index) => {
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
    const choices: AskChoice[] =
      conflict.choices.length > 0
        ? conflict.choices.map((choice) => {
            const patch =
              item && fitToMaterial(choice.fields, item.options, materials);
            return {
              label: choice.label,
              patch,
              selected:
                picked === choice.label &&
                (!item || !patch || matchesOptions(patch, item.options)),
            };
          })
        : dates.map((date) => ({
            label: date,
            dueDate: date,
            selected: picked === date && quote.requestedDueDate === date,
          }));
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
    if (covered.has(question) || MISSING_QUESTION.test(question)) return;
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

export type InterpretNotice = {
  tone: 'warning' | 'info';
  title: string;
  body?: string;
};

/**
 * 해석 결과 안내. 회차 한도 · 판이 바뀜(stale) · 해석 실패는 직접 입력을, 검토 표시는 운영자 확인을 알린다
 * (docs/api.md interpret 응답의 manualInputRequired · stale · roundLimitReached · needsReview)
 */
export function interpretNotice(
  result: InterpretResult,
): InterpretNotice | null {
  if (result.roundLimitReached) {
    return {
      tone: 'warning',
      title: 'AI가 더 물어볼 수 없어요.',
      body: '남은 칸은 직접 골라주세요. 견적을 받으면 운영자가 확인하고 알려드려요.',
    };
  }
  if (result.stale) {
    return {
      tone: 'warning',
      title: '해석하는 동안 조건이 바뀌었어요.',
      body: '다시 제안을 받거나 아래 칸을 직접 골라주세요.',
    };
  }
  if (result.manualInputRequired) {
    return {
      tone: 'warning',
      title: 'AI가 요청을 해석하지 못했어요.',
      body: '아래 칸을 직접 골라주세요. 써주신 요청 글은 그대로 있어요.',
    };
  }
  if (result.needsReview) {
    return { tone: 'info', title: '견적을 받으면 운영자가 한 번 더 확인해요.' };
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
