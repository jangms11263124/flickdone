import {
  clearId,
  findKeywords,
  keywordHits,
  remainingKeywords,
} from './intake-keywords';
import { intakeInput } from '../../test/support/intake.fixture';

describe('사양서 정책 키워드', () => {
  it('고객 글에 없는 사양서 키워드도 모든 쪽에서 정규화해 검사한다', () => {
    const input = intakeInput();
    input.text = '사양서대로 해 주세요';
    input.history = [];
    input.keywordTexts = [];
    input.keywords = { caution: ['의료'], prohibited: ['총기'] };
    input.specPages = [
      { page: 1, text: '용도: 의 료 기기' },
      { page: 2, text: '총기 부품' },
    ];
    expect(findKeywords(input)).toEqual(['의료', '총기']);
    input.specPages = [{ page: 1, text: '회색 2개' }];
    expect(findKeywords(input)).toEqual([]);
  });
});

describe('키워드가 걸린 곳 (B-01)', () => {
  const lists = {
    caution: ['식품', '식기', 'KC', '의료'],
    prohibited: ['무기', '총기'],
  };

  it('걸린 곳마다 주변 글과 따로 쓰였는지를 남긴다', () => {
    const hits = keywordHits(
      [
        '책상에 둘 장식품이에요. 1개만 필요해요',
        '나무 기둥 모양',
        'black cat 키링',
        '총기 부품',
      ],
      lists,
    );
    expect(
      hits.map(({ keyword, standalone }) => [keyword, standalone]),
    ).toEqual([
      ['식품', false], // 장식품 안
      ['무기', false], // 나무 기둥: 낱말 사이
      ['KC', false], // black cat 안
      ['총기', true],
    ]);
    expect(hits[0]!.snippet).toBe('책상에 둘 장식품이에요. 1개만 필요해요');
  });

  it('같은 문장은 어디서 읽어도 같은 key가 된다(공백 차이 무시)', () => {
    const [a] = keywordHits(['책상에 둘 장식품이에요'], lists);
    const [b] = keywordHits(['책상에  둘\n장식품이에요'], lists);
    expect(a!.key).toBe(b!.key);
  });

  it('글끼리 이어 붙여 걸지 않는다', () => {
    expect(keywordHits(['나무', '기둥'], lists)).toEqual([]);
  });

  it('주의 키워드는 판정으로 빼고, 따로 쓰인 금지 키워드는 남긴다', () => {
    const hits = keywordHits(['장식품', '무기질 영양제', '총기 부품'], lists);
    const cleared = new Set(hits.map((hit) => clearId(hit.keyword, hit.key)));
    expect(remainingKeywords(hits, cleared, lists)).toEqual(['총기']);
    expect(remainingKeywords(hits, new Set(), lists)).toEqual([
      '식품',
      '무기',
      '총기',
    ]);
  });

  it('같은 키워드가 다른 곳에도 걸리면 그곳이 해제돼야 뺀다', () => {
    const hits = keywordHits(['장식품', '식품 용기'], lists);
    const cleared = new Set([clearId(hits[0]!.keyword, hits[0]!.key)]);
    expect(remainingKeywords(hits, cleared, lists)).toEqual(['식품']);
  });
});

describe('키워드 검사 경계 (특성 시험)', () => {
  const lists = { caution: ['식품', ' '], prohibited: ['무기'] };

  it('빈 글과 공백뿐인 키워드는 건너뛰고, 같은 곳은 한 번만 남긴다', () => {
    expect(
      keywordHits([null, undefined, '', '식품 용기', '식품 용기'], lists),
    ).toEqual([
      {
        keyword: '식품',
        kind: 'CAUTION',
        snippet: '식품 용기',
        key: '식품용기',
        standalone: true,
      },
    ]);
  });

  it('소문자로 바꾸면 길어지는 글자 뒤에서도 원래 위치로 주변 글을 찾는다', () => {
    expect(
      keywordHits(['İİ 무기', 'İ무기'], { caution: [], prohibited: ['무기'] }),
    ).toEqual([
      {
        keyword: '무기',
        kind: 'PROHIBITED',
        snippet: 'İİ 무기',
        key: 'i̇i̇무기',
        standalone: true,
      },
      {
        keyword: '무기',
        kind: 'PROHIBITED',
        snippet: 'İ무기',
        key: 'i̇무기',
        standalone: false,
      },
    ]);
  });
});
