import { ApiError } from '../common/api-error';
import type { ModelFile, QuoteItem } from './quote-analysis';
import { revisedItems } from './quote-revision';

const now = new Date('2026-11-06T00:00:00Z');
const quote = { id: 'quote-1', customerId: 'customer-1', guestSessionId: null };
const item = (itemNo: number, patch: Partial<QuoteItem> = {}): QuoteItem => ({
  id: `item-${itemNo}`,
  quoteId: 'quote-1',
  itemNo,
  fileId: `file-${itemNo}`,
  materialCode: 'STD_GREY',
  quantity: 50,
  finishCodes: [],
  layerHeightMm: '0.10',
  requestedMaterialText: null,
  requestedFinishText: null,
  draftOptions: null,
  addedAt: now,
  removedAt: null,
  ...patch,
});
const file = (publicId: string, patch: Partial<ModelFile> = {}): ModelFile => ({
  id: `id-${publicId}`,
  publicId,
  ownerId: 'customer-1',
  guestSessionId: null,
  kind: 'MODEL',
  format: 'STL',
  originalName: 'fixture.stl',
  uploadKey: 'fixture/upload',
  storageKey: 'fixture/model',
  sizeBytes: 100,
  sha256: null,
  unit: 'MM',
  status: 'UPLOADED',
  rejectReason: null,
  currentAnalysisJobId: null,
  createdAt: now,
  deletedAt: null,
  purgedAt: null,
  ...patch,
});
const same = {
  materialCode: 'STD_GREY',
  quantity: 50,
  finishCodes: [],
  layerHeightMm: 0.1,
};
const fail = (run: () => unknown) => {
  try {
    run();
  } catch (e) {
    if (e instanceof ApiError) return [e.status, e.code];
    throw e;
  }
  throw new Error('오류가 나지 않았습니다');
};

describe('revisedItems 옵션 변경 품목 목록 (ERD 4.16)', () => {
  const current = [item(1), item(2), item(3)];

  it('바뀐 품목만 갱신하고, 빠진 품목은 빼고, 새 품목은 발급된 마지막 번호 다음부터 붙인다', () => {
    const change = revisedItems(
      current,
      5, // 4·5번은 이미 뺀 품목 → 다시 쓰지 않는다
      [
        { itemNo: 1, ...same },
        { itemNo: 3, ...same, quantity: 20 },
        { fileId: 'fil_new', ...same, layerHeightMm: null },
      ],
      [file('fil_new')],
      quote,
      now,
    );
    expect(change.items.map((i) => i.itemNo)).toEqual([1, 3, 6]);
    expect(change.removed.map((i) => i.itemNo)).toEqual([2]);
    expect(change.changed.map((i) => i.itemNo)).toEqual([3]);
    expect(change.added).toEqual([
      expect.objectContaining({
        quoteId: 'quote-1',
        itemNo: 6,
        fileId: 'id-fil_new',
        quantity: 50,
        layerHeightMm: null,
      }),
    ]);
  });

  it('옵션이 같아도 요청 원문이 남은 품목은 원문을 지우도록 갱신한다', () => {
    const change = revisedItems(
      [item(1, { requestedMaterialText: '투명한 재질' })],
      1,
      [{ itemNo: 1, ...same }],
      [],
      quote,
      now,
    );
    expect(change.changed).toEqual([
      expect.objectContaining({ itemNo: 1, requestedMaterialText: null }),
    ]);
  });

  it.each([
    ['없는 번호', [{ itemNo: 9, ...same }]],
    [
      '중복 번호',
      [
        { itemNo: 1, ...same },
        { itemNo: 1, ...same },
      ],
    ],
  ])('%s는 400', (_, items) => {
    expect(fail(() => revisedItems(current, 3, items, [], quote, now))).toEqual(
      [400, 'VALIDATION_FAILED'],
    );
  });

  it.each([
    ['없는 파일', [], 404, 'NOT_FOUND'],
    ['남의 파일', [file('fil_new', { ownerId: 'other' })], 404, 'NOT_FOUND'],
    [
      '사양서 파일',
      [file('fil_new', { kind: 'SPEC_DOC' })],
      400,
      'VALIDATION_FAILED',
    ],
  ] as const)('새 품목이 %s면 %i', (_, files, status, code) => {
    expect(
      fail(() =>
        revisedItems(
          current,
          3,
          [{ fileId: 'fil_new', ...same }],
          files,
          quote,
          now,
        ),
      ),
    ).toEqual([status, code]);
  });

  it('새 파일 중 남의 파일이 있으면 앞 품목의 종류 오류보다 먼저 404 (ERD 1.9의 앞 단계)', () => {
    expect(
      fail(() =>
        revisedItems(
          current,
          3,
          [
            { fileId: 'fil_spec', ...same },
            { fileId: 'fil_other', ...same },
          ],
          [
            file('fil_spec', { kind: 'SPEC_DOC' }),
            file('fil_other', { ownerId: 'other' }),
          ],
          quote,
          now,
        ),
      ),
    ).toEqual([404, 'NOT_FOUND']);
  });

  it('새 품목 번호가 99를 넘으면 400', () => {
    const items = [{ fileId: 'fil_new', ...same }];
    expect(
      revisedItems(current, 98, items, [file('fil_new')], quote, now).added[0]
        ?.itemNo,
    ).toBe(99);
    expect(
      fail(() =>
        revisedItems(current, 99, items, [file('fil_new')], quote, now),
      ),
    ).toEqual([400, 'VALIDATION_FAILED']);
  });
});
