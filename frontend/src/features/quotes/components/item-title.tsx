import { cn } from '@/lib/utils';
import type { QuoteSheetItem } from '../api/quote-sheet-api';
import { itemTitle } from '../utils/quote-sheet';

// 이름이 길 때 줄이지 않고 남기는 끝 글자 수. 확장자와 끝의 판 표시(rev12_final 등)가 보이게
const TAIL = 10;

/**
 * 품목 번호 · 파일 이름 한 줄. 길면 가운데를 줄여 끝(확장자)을 남긴다: 02 housing_top_ve…final.obj.
 * 화면 읽기 프로그램은 숨긴 전체 이름을 한 번 읽고, 마우스를 올리면 전체 이름이 보인다 (docs/screens.md 5장 24번)
 */
export function ItemTitle({
  item,
  className,
}: {
  item: Pick<QuoteSheetItem, 'itemNo' | 'file'>;
  className?: string;
}) {
  const title = itemTitle(item);
  const head = title.slice(0, -TAIL);
  const tail = title.slice(-TAIL);
  return (
    <span className={cn('block min-w-0', className)}>
      <span className="sr-only">{title}</span>
      <span aria-hidden="true" title={title} className="flex min-w-0">
        <span className="truncate whitespace-pre">{head}</span>
        <span className="shrink-0 whitespace-pre">{tail}</span>
      </span>
    </span>
  );
}
