import { finishLabels } from './catalog-label';
import type { Finish, Material } from '../api/catalog-api';
import type { DraftQuoteItem } from '../api/quotes-api';

type Catalog = { materials: Material[]; finishes: Finish[] };

/**
 * 품목 조건 한 줄 "스탠다드 화이트 · 5개 · 연마 · 10-30" (와이어프레임 02 '나의 제작 요청').
 * 02 아래 바 요약 줄이 쓴다. 파일 이름은 부르는 쪽이 붙인다.
 * 제작 조건 AI 대화의 카드 · 추천 표시는 뺐다 (2026-11-14 2차 QA 38 · 3 · 33번)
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
