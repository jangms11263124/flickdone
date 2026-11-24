import { formatMoney } from '@/lib/format';
import { formatDate } from '@/lib/format-date';
import type { CatalogNames, QuoteRevision } from '../api/quote-sheet-api';
import { precisionLabel } from './item-options';
import { quoteConditionRows } from './quote-conditions';

/** 기본 sort()와 같은 UTF-16 코드 단위 순서 (Sonar S2871: 비교 함수를 드러낸다) */
const byCodeUnit = (a: string, b: string) => (a < b ? -1 : Number(a > b));

export type QuoteChange = { label: string; before: string; after: string };

type RevisionOptions = QuoteRevision['items'][number]['options'];

/** 조건 줄(재질 · 수량 · 후처리 · 정밀도)마다 바뀌었는지 비교할 값. 후처리는 순서와 상관없이 비교한다 */
function comparableOptions(options: RevisionOptions) {
  return [
    options.materialCode,
    options.quantity,
    [...options.finishCodes].sort(byCodeUnit).join(','),
    precisionLabel(options.layerHeightMm),
  ];
}

type RevisionPrice = QuoteRevision['items'][number]['price'];

/** 품목 금액 칸. 아직 정하지 못했으면(price 없음) '금액 확인 중' */
function priceText(price: RevisionPrice, field: 'unitPrice' | 'lineTotal') {
  return price ? formatMoney(price[field]) : '금액 확인 중';
}

export function quoteChanges(
  previous: QuoteRevision,
  current: QuoteRevision,
  names: CatalogNames | null,
): QuoteChange[] {
  const changes: QuoteChange[] = [];
  const add = (
    label: string,
    before: string,
    after: string,
    changed = before !== after,
  ) => {
    if (changed) changes.push({ label, before, after });
  };
  const previousItems = new Map(
    previous.items.map((item) => [item.itemNo, item]),
  );
  for (const item of current.items) {
    const old = previousItems.get(item.itemNo);
    const label = `품목 ${String(item.itemNo).padStart(2, '0')}`;
    if (!old) {
      add(label, '없음', `${item.file.name ?? '이름 없는 파일'} 추가`);
      continue;
    }
    previousItems.delete(item.itemNo);
    const oldRows = quoteConditionRows(old.options, names);
    const newRows = quoteConditionRows(item.options, names);
    const oldValues = comparableOptions(old.options);
    const newValues = comparableOptions(item.options);
    newRows.forEach((row, index) => {
      add(
        `${label} · ${row.label}`,
        oldRows[index].value,
        row.value,
        oldValues[index] !== newValues[index],
      );
    });
    add(
      `${label} · 단가`,
      priceText(old.price, 'unitPrice'),
      priceText(item.price, 'unitPrice'),
    );
    add(
      `${label} · 품목 금액 (부가세 전)`,
      priceText(old.price, 'lineTotal'),
      priceText(item.price, 'lineTotal'),
    );
  }
  for (const item of previousItems.values()) {
    add(
      `품목 ${String(item.itemNo).padStart(2, '0')}`,
      item.file.name ?? '이름 없는 파일',
      '삭제',
    );
  }
  add(
    '합계 (부가세 포함)',
    formatMoney(previous.summary.totalWithVat),
    formatMoney(current.summary.totalWithVat),
  );
  add(
    '예상 납기',
    previous.summary.expectedDueDate
      ? formatDate(previous.summary.expectedDueDate)
      : '확인 중',
    current.summary.expectedDueDate
      ? formatDate(current.summary.expectedDueDate)
      : '확인 중',
  );
  add(
    '희망 수령일',
    previous.requestedDueDate
      ? formatDate(previous.requestedDueDate)
      : '지정 없음',
    current.requestedDueDate
      ? formatDate(current.requestedDueDate)
      : '지정 없음',
  );
  return changes;
}
