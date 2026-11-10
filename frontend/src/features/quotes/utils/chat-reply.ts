import { formatMonthDay } from '@/lib/format';
import { finishLabels } from './catalog-label';
import type { Finish, Material } from '../api/catalog-api';
import type {
  DraftQuote,
  DraftQuoteItem,
  InterpretResult,
} from '../api/quotes-api';
import {
  DUE_KEY,
  describeSuggestion,
  fieldKey,
  sameValue,
  type AppliedChange,
  type Ask,
  type OptionField,
  type Suggestion,
} from './interpret';

type Catalog = { materials: Material[]; finishes: Finish[] };

const OPTION_FIELDS: OptionField[] = [
  'materialCode',
  'quantity',
  'finishCodes',
  'layerHeightMm',
];

// 대화 카드 제목 (docs/screens.md 5장 46 · 47번)
export const FILLED_TITLE = '제작 조건을 채웠어요';
export const ASKS_TITLE = '답이 필요해요';
export const NOT_FOUND_TITLE = '채울 조건을 찾지 못했어요';
export const SAME_TITLE = '지금 조건과 같아요';
/** 채우지 않은(되돌렸거나 저장이 실패한) 제안 */
export const SUGGESTION_TITLE = 'AI 제안';

/** 제작 조건 칸 (AI가 채운 칸에 '추천'을 붙일 때 쓴다) */
export type ConditionField = OptionField | 'requestedDueDate';

/** AI가 채운 칸 한 줄 ("수량 · 5개"). 희망 수령일은 itemNo가 null */
export type FilledRow = {
  key: string;
  itemNo: number | null;
  label: string;
  value: string;
};

/** 제안 한 줄을 칸 이름 · 값으로. 희망 수령일은 '11월 6일'처럼 읽기 쉽게 쓴다 */
export function suggestionRow(
  suggestion: Suggestion,
  catalog: Catalog | null,
): FilledRow {
  const { label, value } = describeSuggestion(suggestion, catalog);
  return {
    key: suggestion.key,
    itemNo: suggestion.itemNo,
    label,
    value:
      suggestion.field === 'requestedDueDate'
        ? formatMonthDay(String(suggestion.value))
        : value,
  };
}

/**
 * AI가 채운 칸 목록 (와이어프레임 v1.1 '제작 조건을 채웠어요'). 희망 수령일을 맨 위에, 그 아래는 품목 · 칸 순서대로.
 * 재질을 바꾸며 함께 빠진 고정밀(적층 두께 null)은 고객이 한 일이 아니라 줄로 보이지 않는다
 */
export function filledRows(
  change: AppliedChange,
  catalog: Catalog | null,
): FilledRow[] {
  const rows: FilledRow[] = [];
  if (change.dueDate) {
    rows.push(
      suggestionRow(
        {
          key: 'due',
          itemNo: null,
          field: 'requestedDueDate',
          value: change.dueDate.value,
          usable: true,
        },
        catalog,
      ),
    );
  }
  for (const { itemNo, patch } of change.items) {
    for (const field of OPTION_FIELDS) {
      const value = patch[field];
      if (value === undefined || value === null) continue;
      rows.push(
        suggestionRow(
          {
            key: `item:${itemNo}:${field}`,
            itemNo,
            field,
            value,
            usable: true,
          },
          catalog,
        ),
      );
    }
  }
  return rows;
}

/**
 * 고른 품목에서 AI가 채운 값이 그대로인 칸. 제작 조건 탭이 그 칸 제목 옆에 '추천'을 붙인다.
 * 고객이 고쳤거나 저장이 실패해 값이 달라진 칸은 빠진다
 */
export function recommendedFields(
  change: AppliedChange | null,
  quote: DraftQuote,
  itemNo: number,
): ReadonlySet<ConditionField> {
  const fields = new Set<ConditionField>();
  if (!change) return fields;
  if (change.dueDate && change.dueDate.value === quote.requestedDueDate) {
    fields.add('requestedDueDate');
  }
  const item = quote.items.find((i) => i.itemNo === itemNo);
  const applied = change.items.find((c) => c.itemNo === itemNo);
  if (!item || !applied) return fields;
  for (const field of OPTION_FIELDS) {
    const value = applied.patch[field];
    if (
      value !== undefined &&
      value !== null &&
      sameValue(value, item.options[field])
    ) {
      fields.add(field);
    }
  }
  return fields;
}

/**
 * 앞 견적에서 지금 견적까지 값이 바뀐 칸의 키 (fieldKey · DUE_KEY). 글을 써 두고 보내기 전에 고객이 고친 칸을 찾는다.
 * 그사이 더한 품목은 고친 칸이 없다
 */
export function editedSince(
  before: DraftQuote,
  after: DraftQuote,
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const item of after.items) {
    const prev = before.items.find((i) => i.itemNo === item.itemNo);
    if (!prev) continue;
    for (const field of OPTION_FIELDS) {
      if (!sameValue(prev.options[field], item.options[field])) {
        keys.add(fieldKey(item.itemNo, field));
      }
    }
  }
  if (before.requestedDueDate !== after.requestedDueDate) keys.add(DUE_KEY);
  return keys;
}

/**
 * 품목 조건 한 줄 "스탠다드 화이트 · 5개 · 연마 · 10-30" (와이어프레임 02 '나의 제작 요청').
 * 아래 바 요약 줄과 새로고침 뒤 대화의 '지금 조건'이 같이 쓴다. 파일 이름은 부르는 쪽이 붙인다
 */
export function itemConditionsLine(
  item: DraftQuoteItem,
  catalog: Catalog | null,
  dueDate: string | null,
) {
  const { options } = item;
  const material = catalog?.materials.find(
    (m) => m.code === options.materialCode,
  );
  const finishNames = finishLabels(
    options.finishCodes.map(
      (code) => catalog?.finishes.find((f) => f.code === code)?.name,
    ),
  ).join(' · ');
  return [
    material?.name ?? '재질 선택 필요',
    options.quantity ? `${options.quantity}개` : '수량 선택 필요',
    finishNames || '기본 후처리',
    dueDate?.slice(5),
  ]
    .filter(Boolean)
    .join(' · ');
}

/** 지난 AI 답 (다음 글을 보내면 지금 답을 이 모양으로 남긴다). 누르는 것 없이 글만 */
export type PastReply = {
  title: string;
  rows: FilledRow[];
  /** 물음 · 고른 답 줄. key는 물음 키로 만든다 (파일 둘이 같은 물음일 수 있다) */
  lines: { key: string; text: string }[];
};

/**
 * 해석 결과에 채울 조건이 하나도 없었는지 (제안 · 되물음 · 안내 모두 없음).
 * items가 비었으면 글에서 조건을 찾지 못한 것이고, 있으면 지금 값과 같은 것이다
 */
export function nothingToFill(result: InterpretResult) {
  return (
    result.items.every((row) => Object.keys(row.fields).length === 0) &&
    !result.common.requestedDueDate
  );
}

/**
 * 지금 답을 지난 답으로 남길 때의 제목 · 줄. 남길 답이 없으면 null.
 * 새로고침 뒤 되살린 결과는 제안이 없어 안내 · 되물음이 있을 때만 남긴다
 */
export function pastReply({
  error,
  notice,
  applied,
  suggestions = [],
  asks,
  catalog,
  quote,
  result,
  restored = false,
}: {
  error: string | null;
  notice: string | null;
  applied: AppliedChange | null;
  /** 채우지 않고 남은 제안 (되돌렸거나 저장이 실패함). 채운 것이 없을 때 줄로 남긴다 */
  suggestions?: Suggestion[];
  asks: Ask[];
  catalog: Catalog | null;
  /** 파일이 여럿이면 물음 앞에 파일 이름을 붙인다 */
  quote: DraftQuote;
  result: InterpretResult | null;
  restored?: boolean;
}): PastReply | null {
  if (error) return { title: error, rows: [], lines: [] };
  if (!result) return null;
  if (restored && !notice && asks.length === 0) return null;
  const offered = applied
    ? []
    : suggestions.filter((s) => s.usable).map((s) => suggestionRow(s, catalog));
  const rows = applied ? filledRows(applied, catalog) : offered;
  const named = quote.items.length > 1;
  // 고른 답이 있으면 물음 아래에 남긴다
  const lines = asks.flatMap((ask) => {
    const name = named
      ? quote.items.find((i) => i.itemNo === ask.itemNo)?.file.name
      : undefined;
    const text = name ? `${name} · ${ask.message}` : ask.message;
    const picked = ask.choices.find((choice) => choice.selected)?.label;
    const line = { key: ask.key, text };
    return picked
      ? [line, { key: `${ask.key}:answer`, text: `고른 답 · ${picked}` }]
      : [line];
  });
  let title = notice;
  if (!title && applied && rows.length > 0) title = FILLED_TITLE;
  if (!title && offered.length > 0) title = SUGGESTION_TITLE;
  if (!title && asks.length > 0) title = ASKS_TITLE;
  title ??= nothingToFill(result) ? NOT_FOUND_TITLE : SAME_TITLE;
  return { title, rows, lines };
}
