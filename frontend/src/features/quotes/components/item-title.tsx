import { MiddleTruncate } from '@/components/ui/middle-truncate';
import { cn } from '@/lib/utils';
import type { QuoteSheetItem } from '../api/quote-sheet-api';
import { itemTitle } from '../utils/quote-sheet';

/**
 * 품목 번호 · 파일 이름 한 줄. 길면 가운데를 줄여 끝(확장자)을 남긴다: 02 housing_top_ve…final.obj
 * (docs/screens.md 5장 24번)
 */
export function ItemTitle({
  item,
  className,
}: Readonly<{
  item: Pick<QuoteSheetItem, 'itemNo' | 'file'>;
  className?: string;
}>) {
  return (
    <MiddleTruncate
      text={itemTitle(item)}
      className={cn('font-filename', className)}
    />
  );
}
