import type { CatalogNames, QuoteSheetItem } from '../api/quote-sheet-api';
import { quoteConditionRows } from '../utils/quote-conditions';

export function ItemOptionSummary({
  options,
  names,
  quantityLabel,
}: Readonly<{
  options: QuoteSheetItem['options'];
  names: CatalogNames | null;
  quantityLabel?: string | null;
}>) {
  return (
    <dl className="grid gap-1 text-caption">
      {quoteConditionRows(options, names).map(({ label, value }) => (
        <div
          key={label}
          className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-2"
        >
          <dt className="font-normal text-muted-foreground">{label}</dt>
          <dd className="font-medium wrap-anywhere">
            {label === '수량' ? (quantityLabel ?? value) : value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
