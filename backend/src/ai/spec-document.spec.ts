import { shouldReviewIntake } from './intake-review';
import { emptyProposal } from './intake.types';
import {
  SpecReadError,
  attachSpecPages,
  pageOf,
  specFormat,
  splitPages,
  storedSpecPages,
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
  it('구분선으로 쪽을 나누고, 사양서의 치수는 따로 읽지 않는다 (2차 QA 41)', () => {
    const pages = splitPages(
      '===PAGE_2===\n수량 3개\n===PAGE_1===\n재질 PLA\nX 50mm Y 30mm Z 20mm',
      [1, 2],
    );
    expect(pages).toEqual([
      { page: 1, text: '재질 PLA\nX 50mm Y 30mm Z 20mm' },
      { page: 2, text: '수량 3개' },
    ]);
  });

  it('한 쪽이면 구분선이 없어도 그 쪽으로 본다', () => {
    expect(splitPages('수량 3개', [1])).toEqual([
      { page: 1, text: '수량 3개' },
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

describe('저장한 전사 다시 쓰기', () => {
  it('지금 모양과 치수가 있던 예전 모양 모두 쪽 글만 꺼낸다', () => {
    expect(storedSpecPages({ pages: [{ page: 1, text: '수량 3개' }] })).toEqual(
      [{ page: 1, text: '수량 3개' }],
    );
    const old = {
      pages: [
        {
          page: 1,
          text: 'X 50mm Y 30mm Z 20mm',
          dimensions: { x: 50, y: 30, z: 20, quote: 'X 50mm Y 30mm Z 20mm' },
        },
        { page: 2, text: '수량 3개', dimensions: null },
      ],
    };
    expect(storedSpecPages(old)).toEqual([
      { page: 1, text: 'X 50mm Y 30mm Z 20mm' },
      { page: 2, text: '수량 3개' },
    ]);
  });

  it.each([
    ['기록 없음', undefined],
    ['쪽 없음', { pages: [] }],
    ['모르는 칸', { pages: [{ page: 1, text: '가', extra: 1 }] }],
    ['쪽 번호 0', { pages: [{ page: 0, text: '가' }] }],
  ])('%s → 다시 읽는다(null)', (_, result) => {
    expect(storedSpecPages(result)).toBeNull();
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

describe('사양서 검토 규칙', () => {
  it('사양서를 읽었으면 그것만으로 검토로 보내지 않는다(치수 비교 없음, 2차 QA 41)', () => {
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
    expect(shouldReviewIntake({ ...base, specUnreviewed: true })).toBe(true);
  });
});
