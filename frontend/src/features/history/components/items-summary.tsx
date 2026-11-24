import { itemsSummary } from '../utils/order-summary';

/**
 * 08 목록 품목 한 줄 `bracket_v3.stl 외 2건` (주문 탭 · 견적 탭 · 휴대폰 카드가 같다, QA 113 · 114).
 * 긴 파일 이름은 뒤를 '…'로 줄이고(QA 후속 2026-11-13, 가운데 줄임 대신) ` 외 N건`은 늘 보인다.
 * 줄인 이름 전체는 마우스를 올리면(title) 보이고, 화면 읽기 프로그램은 전체 글자를 그대로 읽는다
 */
export function ItemsSummaryText({
  firstFileName,
  itemsCount,
}: Readonly<{
  firstFileName: string | null | undefined;
  itemsCount: number | null | undefined;
}>) {
  const { fileName, rest } = itemsSummary(firstFileName, itemsCount);
  return (
    <span className="flex min-w-0 items-baseline">
      {fileName && (
        <span title={fileName} className="min-w-0 truncate font-filename">
          {fileName}
        </span>
      )}
      {rest && (
        <span className="shrink-0 whitespace-pre tabular-nums">{rest}</span>
      )}
    </span>
  );
}
