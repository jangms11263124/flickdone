import { shouldReviewIntake } from './intake-review';
import { emptyProposal } from './intake.types';
import {
  SpecReadError,
  attachSpecPages,
  compareDimensions,
  dimensionConflicts,
  documentDimensions,
  pageOf,
  specFormat,
  splitPages,
} from './spec-document';
import { intakeInput } from '../../test/support/intake.fixture';

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);

describe('사양서 형식', () => {
  it('앞 바이트로 PDF·PNG·JPG만 알아본다', () => {
    expect(specFormat(Buffer.from('%PDF-1.4\n'))).toBe('PDF');
    expect(specFormat(PNG)).toBe('PNG');
    expect(specFormat(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('JPG');
    expect(specFormat(Buffer.from('<html>'))).toBeNull();
  });
});

describe('쪽 나누기', () => {
  it('구분선으로 쪽을 나누고 쪽마다 문서 치수를 찾는다', () => {
    const pages = splitPages(
      '===PAGE_2===\n수량 3개\n===PAGE_1===\n재질 PLA\nX 50mm Y 30mm Z 20mm',
      [1, 2],
    );
    expect(pages.map((page) => page.page)).toEqual([1, 2]);
    expect(pages[0]!.dimensions).toEqual({
      x: 50,
      y: 30,
      z: 20,
      quote: 'X 50mm Y 30mm Z 20mm',
    });
    expect(pages[1]!.dimensions).toBeNull();
  });

  it('한 쪽이면 구분선이 없어도 그 쪽으로 본다', () => {
    expect(splitPages('수량 3개', [1])).toEqual([
      { page: 1, text: '수량 3개', dimensions: null },
    ]);
  });

  it.each([
    ['구분선 없이 여러 쪽', '전부 한 덩어리', [1, 2]],
    ['보낸 쪽 누락', '===PAGE_1===\n가', [1, 2]],
    ['보내지 않은 쪽', '===PAGE_1===\n가\n===PAGE_3===\n나', [1, 2]],
    ['같은 쪽 두 번', '===PAGE_1===\n가\n===PAGE_1===\n나', [1, 2]],
    ['빈 쪽', '===PAGE_1===\n\n===PAGE_2===\n나', [1, 2]],
  ])('%s → 다시 시도할 오류', (_, raw, pages) => {
    expect(() => splitPages(raw, pages)).toThrow(SpecReadError);
  });
});

describe('문서 치수', () => {
  it.each([
    ['X: 50 mm, Y = 30.5mm, Z 20mm', { x: 50, y: 30.5, z: 20 }],
    ['크기 x 12mm y 8mm z 4mm', { x: 12, y: 8, z: 4 }],
  ])('%s', (text, expected) => {
    expect(documentDimensions(text)).toMatchObject(expected);
  });

  it.each([
    ['축 하나가 두 번', 'X 50mm Y 30mm Z 20mm 또는 X 60mm'],
    ['축 누락', 'X 50mm Y 30mm'],
    ['0mm', 'X 0mm Y 30mm Z 20mm'],
    ['멀리 떨어진 값', `X 50mm ${'가'.repeat(250)} Y 30mm Z 20mm`],
    ['단위 없음', 'X 50 Y 30 Z 20'],
  ])('%s → 추측하지 않는다', (_, text) => {
    expect(documentDimensions(text)).toBeNull();
  });
});

describe('근거 쪽 번호', () => {
  const pages = [
    { page: 1, text: '재질: 투명 레진' },
    { page: 2, text: '수량:  3 개' },
  ];

  it('공백 차이는 무시하고 처음 나온 쪽을 찾는다', () => {
    expect(pageOf('수량: 3개', pages)).toBe(2);
    expect(pageOf('없는 글', pages)).toBeUndefined();
    expect(pageOf('', pages)).toBeUndefined();
  });

  it('고객 글에도 있는 근거에는 쪽 번호를 붙이지 않는다', () => {
    const proposal = {
      items: [
        {
          evidence: {
            materialCode: { quote: '투명 레진' },
            quantity: { quote: '수량: 3개' },
          },
        },
      ],
      common: { evidence: {} },
      unboundCandidates: [],
    };
    attachSpecPages(proposal, '투명 레진으로 해 주세요', pages);
    expect(proposal.items[0]!.evidence).toEqual({
      materialCode: { quote: '투명 레진' },
      quantity: { quote: '수량: 3개', page: 2 },
    });
  });
});

describe('문서 치수와 실제 크기', () => {
  const TOLERANCE = 0.1; // 시드 기본값 REVIEW.dimension_tolerance

  it('방향을 모르므로 축 순서와 상관없이 비교한다', () => {
    expect(
      compareDimensions(
        { x: 20, y: 50, z: 30 },
        { x: 50, y: 30, z: 20 },
        TOLERANCE,
      ),
    ).toBe('MATCH');
  });

  it('축마다 max(0.5mm, 정책 허용 비율)까지는 같은 크기로 본다 (S15P31D110-282)', () => {
    const bbox = { x: 100, y: 10, z: 10 };
    expect(compareDimensions({ x: 108, y: 10, z: 10 }, bbox, TOLERANCE)).toBe(
      'MATCH',
    );
    expect(compareDimensions({ x: 112, y: 10, z: 10 }, bbox, TOLERANCE)).toBe(
      'MISMATCH',
    );
    // 작은 부품은 0.5mm까지 문서 반올림으로 본다
    const small = { x: 3, y: 2, z: 1 };
    expect(compareDimensions({ x: 3.4, y: 2, z: 1 }, small, TOLERANCE)).toBe(
      'MATCH',
    );
    // 정책 비율을 바꾸면 결과도 바뀐다
    expect(compareDimensions({ x: 108, y: 10, z: 10 }, bbox, 0.02)).toBe(
      'MISMATCH',
    );
    expect(compareDimensions({ x: 101.9, y: 10.4, z: 9.6 }, bbox, 0.02)).toBe(
      'MATCH',
    );
  });

  it('인치 숫자를 mm로 적은 경우를 따로 알린다', () => {
    expect(
      compareDimensions(
        { x: 2, y: 1, z: 1 },
        { x: 50.8, y: 25.4, z: 25.4 },
        TOLERANCE,
      ),
    ).toBe('INCH_SCALE');
  });

  it('인치 파일을 mm로 올려 25.4배 작아진 경우도 알리고 측정값은 바꾸지 않는다', () => {
    const actual = { x: 2, y: 1, z: 0.5 };
    expect(
      compareDimensions({ x: 50.8, y: 25.4, z: 12.7 }, actual, TOLERANCE),
    ).toBe('INCH_SCALE');
    expect(actual).toEqual({ x: 2, y: 1, z: 0.5 });
  });

  const page = (text: string, page = 1) => ({
    page,
    text,
    dimensions: documentDimensions(text),
  });

  it('품목이 하나면 그 품목과 비교해 다르면 확인 항목을 만든다', () => {
    const conflicts = dimensionConflicts(
      [page('X 80mm Y 30mm Z 20mm')],
      [{ itemNo: 1, fileName: 'a.stl', bboxMm: { x: 50, y: 30, z: 20 } }],
      TOLERANCE,
    );
    expect(conflicts).toEqual([
      {
        itemNo: 1,
        field: 'dimensions',
        message:
          '사양서 1쪽 치수(X 80mm Y 30mm Z 20mm)와 올린 파일 크기(50×30×20mm)가 달라요. 맞는 파일인지 확인해 주세요.',
        options: [],
        choices: [],
      },
    ]);
  });

  it('같으면, 바운딩 박스가 없으면, 어느 품목인지 모르면 만들지 않는다', () => {
    const items = [
      { itemNo: 1, fileName: 'a.stl', bboxMm: { x: 50, y: 30, z: 20 } },
      { itemNo: 2, fileName: 'b.stl', bboxMm: { x: 10, y: 10, z: 10 } },
    ];
    expect(
      dimensionConflicts(
        [page('X 50mm Y 30mm Z 20mm')],
        [items[0]!],
        TOLERANCE,
      ),
    ).toEqual([]);
    expect(
      dimensionConflicts(
        [page('X 80mm Y 30mm Z 20mm')],
        [{ itemNo: 1, fileName: 'a.stl' }],
        TOLERANCE,
      ),
    ).toEqual([]);
    expect(
      dimensionConflicts([page('X 80mm Y 30mm Z 20mm')], items, TOLERANCE),
    ).toEqual([]);
  });

  it('여러 품목이면 그 쪽에 파일 이름이 적힌 품목과만 비교한다', () => {
    const conflicts = dimensionConflicts(
      [page('b.stl\nX 80mm Y 30mm Z 20mm', 2)],
      [
        { itemNo: 1, fileName: 'a.stl', bboxMm: { x: 80, y: 30, z: 20 } },
        { itemNo: 2, fileName: 'b.stl', bboxMm: { x: 10, y: 10, z: 10 } },
      ],
      TOLERANCE,
    );
    expect(conflicts.map((c) => [c.itemNo, c.field])).toEqual([
      [2, 'dimensions'],
    ]);
  });

  it('치수가 다르면 회차와 상관없이 검토로 보낸다', () => {
    const base = {
      alreadyNeedsReview: false,
      specUnreviewed: false,
      round: 1,
      maxRounds: 2,
      proposal: { ...emptyProposal(intakeInput()), missing: [] },
      manualInputRequired: false,
      stale: false,
    };
    expect(shouldReviewIntake(base)).toBe(false);
    expect(shouldReviewIntake({ ...base, specDimensionMismatch: true })).toBe(
      true,
    );
  });
});
