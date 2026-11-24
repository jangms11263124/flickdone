import { DfmBadge } from '@/components/status/status-badge';
import { RenameFileButton } from '@/features/files/components/rename-file';
import { formatQuantity } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { CatalogNames, QuoteSheetItem } from '../api/quote-sheet-api';
import { dfmNoticeOnly, itemTitle, lineBreakdown } from '../utils/quote-sheet';
import { ItemTitle } from './item-title';
import { ItemOptionSummary } from './item-option-summary';

type QuoteItemListProps = {
  items: QuoteSheetItem[];
  names: CatalogNames | null;
  selectedNo: number | undefined;
  onSelect: (itemNo: number) => void;
  /** 파일 이름을 바꾼 뒤 견적서를 다시 읽는다. 있으면 품목마다 이름 옆에 연필을 둔다 (4차 QA 8번) */
  onRenamed?: () => void;
};

function quantityText(item: QuoteSheetItem) {
  const { quantity } = item.options;
  if (quantity === null) return null;
  const percent = item.price
    ? lineBreakdown(item.price, quantity).discountPercent
    : 0;
  return percent > 0
    ? `${formatQuantity(quantity)} (${percent}% 할인)`
    : formatQuantity(quantity);
}

/**
 * 견적서 왼쪽 품목 목록. 누르면 가운데에 그 품목의 단가 내역 · 검사 결과를 보인다.
 * 품목 금액(부가세 전)은 두지 않는다. 고객 화면 금액은 부가세 포함으로 맞추고 부가세 전 금액은 단가 내역 · 견적 금액 안에만 둔다 (docs/ui-rules.md 3.15, S15P31D110-330)
 */
export function QuoteItemList({
  items,
  names,
  selectedNo,
  onSelect,
  onRenamed,
}: Readonly<QuoteItemListProps>) {
  return (
    <section
      aria-labelledby="quote-items-title"
      className="grid min-w-0 content-start gap-3"
    >
      <h2 id="quote-items-title" className="text-title font-semibold">
        품목{' '}
        <span className="font-normal text-muted-foreground">
          {items.length}개
        </span>
      </h2>
      <ul className="grid gap-2">
        {items.map((item) => {
          const selected = item.itemNo === selectedNo;
          return (
            // 연필은 품목 버튼 안에 넣을 수 없어(버튼 안 버튼) 카드 오른쪽 위에 겹쳐 둔다
            <li key={item.itemNo} className="relative">
              <button
                type="button"
                aria-pressed={selected}
                onClick={() => onSelect(item.itemNo)}
                className={cn(
                  'grid w-full gap-1 rounded-card border p-3 text-left transition-colors',
                  // 오른쪽 위 연필 자리만큼 글을 비운다
                  onRenamed && 'pr-12',
                  selected
                    ? 'border-primary bg-accent'
                    : 'border-border bg-card hover:bg-secondary',
                )}
              >
                <ItemTitle item={item} className="text-label font-semibold" />
                <ItemOptionSummary
                  options={item.options}
                  names={names}
                  quantityLabel={quantityText(item)}
                />
                {(!item.price || item.dfm.verdict !== 'PASS') && (
                  <span className="flex flex-wrap items-center gap-2">
                    {!item.price && (
                      <span className="text-caption text-muted-foreground">
                        금액 확인 중
                      </span>
                    )}
                    {/* 제작 가능(PASS)은 표시하지 않고, 경고 개수는 견적 금액 상자에만 둔다 (docs/screens.md 5장 4번) */}
                    {item.dfm.verdict !== 'PASS' && (
                      <DfmBadge
                        verdict={item.dfm.verdict}
                        noticeOnly={dfmNoticeOnly(item.dfm)}
                        icon={null}
                      />
                    )}
                  </span>
                )}
              </button>
              {/* 모델 원본 받기 아이콘은 두지 않는다. 말로 만든 모델 · 작품 원본을 주문 없이 받아 가지 않게 (docs/ui-rules.md 4.8) */}
              {onRenamed && (
                <RenameFileButton
                  name={item.file.name ?? itemTitle(item)}
                  fileId={item.file.fileId}
                  onRenamed={onRenamed}
                  className="absolute top-2 right-2"
                />
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
