import { formatMoney } from '@/lib/format';
import { formatDate } from '@/lib/format-date';
import type { CatalogNames, QuoteRevision } from '../api/quote-sheet-api';
import { precisionLabel } from './item-options';
import { quoteConditionRows } from './quote-conditions';

export type QuoteChange = { label: string; before: string; after: string };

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
    const oldValues = [
      old.options.materialCode,
      old.options.quantity,
      [...old.options.finishCodes].sort().join(','),
      precisionLabel(old.options.layerHeightMm),
    ];
    const newValues = [
      item.options.materialCode,
      item.options.quantity,
      [...item.options.finishCodes].sort().join(','),
      precisionLabel(item.options.layerHeightMm),
    ];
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
      old.price ? formatMoney(old.price.unitPrice) : '금액 확인 중',
      item.price ? formatMoney(item.price.unitPrice) : '금액 확인 중',
    );
    add(
      `${label} · 품목 금액 (부가세 전)`,
      old.price ? formatMoney(old.price.lineTotal) : '금액 확인 중',
      item.price ? formatMoney(item.price.lineTotal) : '금액 확인 중',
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
