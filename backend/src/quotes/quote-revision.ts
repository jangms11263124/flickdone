import { ApiError } from '../common/api-error';
import { uuidv7 } from '../common/uuid';
import type { ModelFile, QuoteItem } from './quote-analysis';
import type { QuoteRow } from './quote.repository';
import type { RevisionCommand } from './quote.schema';

type Options = {
  materialCode: string;
  quantity: number;
  finishCodes: string[];
  layerHeightMm?: number | null | undefined;
};

/** 옵션을 정하면 요청 원문(마스터에 없는 재질·후공정 글)은 해소된 것으로 지운다 (ERD 4.15 조정·4.16 옵션 변경) */
export function withOptions(item: QuoteItem, options: Options): QuoteItem {
  return {
    ...item,
    materialCode: options.materialCode,
    quantity: options.quantity,
    finishCodes: options.finishCodes,
    layerHeightMm: options.layerHeightMm?.toString() ?? null,
    requestedMaterialText: null,
    requestedFinishText: null,
  };
}

export const newFileIds = (input: Pick<RevisionCommand, 'items'>) =>
  input.items.flatMap((i) => ('fileId' in i ? [i.fileId] : []));

const optionKey = (i: QuoteItem) =>
  JSON.stringify([
    i.materialCode,
    i.quantity,
    i.finishCodes,
    i.layerHeightMm === null ? null : Number(i.layerHeightMm),
    i.requestedMaterialText,
    i.requestedFinishText,
  ]);

const invalid = (message: string) =>
  new ApiError(400, 'VALIDATION_FAILED', message);

/**
 * 옵션 변경 요청(원하는 품목 전체)을 작업 중 품목으로 바꾼다 (docs/api.md 5장 처리 순서 3, ERD 4.16). DB를 읽지 않는다.
 * 기존 품목은 이 견적의 번호를 중복 없이, 새 품목은 본인 MODEL 파일로 발급된 마지막 번호 다음부터(99까지) 붙인다.
 * 파일 상태(삭제·업로드 중·INVALID)는 계산할 때 품목 번호와 함께 본다 (QuoteService.measurements)
 */
export function revisedItems(
  current: readonly QuoteItem[],
  lastItemNo: number,
  requested: RevisionCommand['items'],
  files: readonly ModelFile[],
  quote: Pick<QuoteRow, 'id' | 'customerId' | 'guestSessionId'>,
  now: Date,
) {
  const keptNos = requested.flatMap((r) => ('itemNo' in r ? [r.itemNo] : []));
  if (
    new Set(keptNos).size !== keptNos.length ||
    keptNos.some((no) => !current.some((c) => c.itemNo === no))
  )
    throw invalid('이 견적의 품목을 중복 없이 지정해 주세요');
  // 새 파일 모두의 소유(404)를 먼저, 그다음 종류(400) (ERD 1.9의 앞 단계) → 남의 파일이 있는지·무슨 종류인지 알리지 않는다
  const owned = new Map(
    files
      .filter(
        (f) =>
          f.ownerId === quote.customerId &&
          f.guestSessionId === quote.guestSessionId,
      )
      .map((f) => [f.publicId, f]),
  );
  const fileIds = newFileIds({ items: requested });
  if (fileIds.some((id) => !owned.has(id)))
    throw new ApiError(404, 'NOT_FOUND', '파일을 찾을 수 없습니다');
  if (fileIds.some((id) => owned.get(id)?.kind !== 'MODEL'))
    throw invalid('파일 종류가 맞지 않습니다');
  let next = lastItemNo;
  const added: QuoteItem[] = [];
  const items = requested.map((r) => {
    if ('itemNo' in r) {
      // 위에서 모든 번호가 이 견적에 있는지 확인했다
      const kept = current.find((c) => c.itemNo === r.itemNo);
      if (!kept) throw invalid('이 견적의 품목을 중복 없이 지정해 주세요');
      return withOptions(kept, r);
    }
    const file = owned.get(r.fileId)!;
    next += 1;
    if (next > 99) throw invalid('품목 번호는 99까지입니다');
    const item = withOptions(
      {
        id: uuidv7(),
        quoteId: quote.id,
        itemNo: next,
        fileId: file.id,
        materialCode: null,
        quantity: null,
        finishCodes: [],
        layerHeightMm: null,
        requestedMaterialText: null,
        requestedFinishText: null,
        draftOptions: null,
        addedAt: now,
        removedAt: null,
      },
      r,
    );
    added.push(item);
    return item;
  });
  return {
    items,
    added,
    removed: current.filter((c) => !keptNos.includes(c.itemNo)),
    // 옵션이 그대로인 품목은 다시 쓰지 않는다
    changed: items.filter((i) => {
      const before = current.find((c) => c.id === i.id);
      return before !== undefined && optionKey(before) !== optionKey(i);
    }),
  };
}
export type RevisedItems = ReturnType<typeof revisedItems>;
