import {
  clearedKeys,
  judgedKeys,
  KeywordJudge,
  quoteKeywords,
  recordedKeywords,
  reviewKeywords,
  withoutKeywordChecks,
  type KeywordQuestion,
} from './keyword-context';

const lists = { caution: ['식품', '의료'], prohibited: ['무기', '총기'] };

class FakeJudge extends KeywordJudge {
  asked: KeywordQuestion[][] = [];
  constructor(
    private readonly answer: (questions: KeywordQuestion[]) => unknown,
  ) {
    super();
  }
  judge(questions: KeywordQuestion[]) {
    this.asked.push(questions);
    return Promise.resolve({
      rawOutput: JSON.stringify(this.answer(questions)),
      model: 'fake',
      latencyMs: 1,
    });
  }
}
const irrelevant = (questions: KeywordQuestion[]) => ({
  checks: questions.map((q) => ({
    id: q.id,
    relevant: false,
    reason_ko: '다른 낱말의 일부',
  })),
});

describe('걸린 키워드의 문맥 판정 (B-01)', () => {
  it('걸린 것이 없으면 Qwen을 부르지 않는다', async () => {
    const judge = new FakeJudge(irrelevant);
    const review = await reviewKeywords(judge, ['회색 2개'], lists);
    expect(judge.asked).toEqual([]);
    expect(review).toMatchObject({
      flaggedKeywords: [],
      keywordJudge: { status: 'NOT_NEEDED' },
    });
  });

  it('"장식품"의 식품은 Qwen이 아니라고 하면 뺀다', async () => {
    const judge = new FakeJudge(irrelevant);
    const review = await reviewKeywords(
      judge,
      ['책상에 둘 장식품이에요. 1개만 필요해요'],
      lists,
    );
    expect(judge.asked[0]).toEqual([
      {
        id: 'K1',
        keyword: '식품',
        kind: 'CAUTION',
        snippet: '책상에 둘 장식품이에요. 1개만 필요해요',
      },
    ]);
    expect(review.flaggedKeywords).toEqual([]);
    expect(review.keywordChecks).toEqual([
      expect.objectContaining({ keyword: '식품', relevant: false }),
    ]);
    expect(review.keywordJudge.status).toBe('JUDGED');
  });

  it('Qwen이 맞다고 하거나 답하지 않은 곳은 남긴다', async () => {
    const judge = new FakeJudge((questions) => ({
      checks: [
        { id: questions[0]!.id, relevant: true, reason_ko: '식품 용기' },
      ],
    }));
    const review = await reviewKeywords(
      judge,
      ['식품 용기로 써요', '의료용 보조기'],
      lists,
    );
    expect(review.flaggedKeywords).toEqual(['식품', '의료']);
  });

  it('따로 쓰인 금지 키워드는 묻지도 빼지도 않는다', async () => {
    const judge = new FakeJudge(irrelevant);
    const review = await reviewKeywords(
      judge,
      ['총기 부품', '나무 기둥'],
      lists,
    );
    expect(judge.asked[0]!.map((q) => q.keyword)).toEqual(['무기']);
    expect(review.flaggedKeywords).toEqual(['총기']);
  });

  it('모델을 못 쓰거나 형식이 틀리면 걸린 것을 모두 남긴다', async () => {
    for (const judge of [
      new FakeJudge(() => ({ checks: 'no' })),
      new (class extends KeywordJudge {
        judge(): never {
          throw new Error('MODEL_DISABLED');
        }
      })(),
    ]) {
      const review = await reviewKeywords(judge, ['장식품'], lists);
      expect(review).toMatchObject({
        flaggedKeywords: ['식품'],
        keywordChecks: [],
        keywordJudge: { status: 'FAILED' },
      });
    }
  });

  it('앞 회차 판정은 다시 묻지 않고 쓴다', async () => {
    const first = await reviewKeywords(
      new FakeJudge(irrelevant),
      ['장식품'],
      lists,
    );
    const cleared = clearedKeys([
      { keywordChecks: first.keywordChecks },
      null,
      { keywordChecks: 'broken' },
    ]);
    const judge = new FakeJudge(irrelevant);
    const again = await reviewKeywords(judge, ['장식품'], lists, cleared);
    expect(judge.asked).toEqual([]);
    expect(again.flaggedKeywords).toEqual([]);
  });

  it('한 키워드를 풀어도 같은 주변 글의 다른 키워드는 남는다 (MR !331 리뷰 P1)', async () => {
    // 40자 안쪽 글은 앞뒤 20자 창이 글 전체라 모든 키워드의 주변 글이 같다
    const byKeyword =
      (relevantOf: Record<string, boolean>) =>
      (questions: KeywordQuestion[]) => ({
        checks: questions.map((q) => ({
          id: q.id,
          relevant: relevantOf[q.keyword] ?? true,
          reason_ko: '판정',
        })),
      });
    const medical = await reviewKeywords(
      new FakeJudge(byKeyword({ 식품: false, 의료: true })),
      ['책상에 둘 장식품인데 의료용으로도 써요'],
      lists,
    );
    expect(medical.flaggedKeywords).toEqual(['의료']);
    const weapon = await reviewKeywords(
      new FakeJudge(byKeyword({ 식품: false, 총기: true })),
      ['장식품 총기류'],
      lists,
    );
    expect(weapon.flaggedKeywords).toEqual(['총기']);
    // 다음 회차·견적 받기에서 읽는 해제 기록도 키워드별이다. 판정한 곳은 다시 묻지 않으므로
    // 다음 회차에 "아님"이 와도 의료는 풀리지 않는다
    const stored = [{ keywordChecks: medical.keywordChecks }];
    const judge = new FakeJudge(irrelevant);
    const again = await reviewKeywords(
      judge,
      ['책상에 둘 장식품인데 의료용으로도 써요'],
      lists,
      clearedKeys(stored),
      judgedKeys(stored),
    );
    expect(judge.asked).toEqual([]);
    expect(again.flaggedKeywords).toEqual(['의료']);
  });

  it('같은 곳에 판정이 엇갈리면 "그 뜻 맞음"이 이긴다', async () => {
    const twice = await reviewKeywords(
      new FakeJudge((questions) => ({
        checks: [
          { id: questions[0]!.id, relevant: false, reason_ko: '아님' },
          { id: questions[0]!.id, relevant: true, reason_ko: '식품 용도' },
        ],
      })),
      ['장식품'],
      lists,
    );
    expect(twice.flaggedKeywords).toEqual(['식품']);
    expect(twice.keywordChecks).toEqual([
      expect.objectContaining({ keyword: '식품', relevant: true }),
    ]);
    const cleared = clearedKeys([
      { keywordChecks: [{ keyword: '식품', key: '장식품', relevant: false }] },
      { keywordChecks: [{ keyword: '식품', key: '장식품', relevant: true }] },
    ]);
    expect(cleared.size).toBe(0);
  });

  it('견적 받기: 고객 글에서 모두 풀린 키워드는 해석 기록 안에서도 푼다 (MR !331 리뷰 P3)', async () => {
    const customer = ['책상에 둘 장식품이에요'];
    const first = await reviewKeywords(
      new FakeJudge(irrelevant),
      customer,
      lists,
    );
    const cleared = clearedKeys([{ keywordChecks: first.keywordChecks }]);
    // 모델이 쓴 질문이 고객 낱말을 다른 앞뒤 글로 옮겨 담는다
    const record = [
      JSON.stringify({ questions: ['장식품의 크기를 알려주세요'] }),
    ];
    expect(quoteKeywords(customer, record, lists, cleared)).toEqual([]);
    // 고객 글에 없고 해석 기록에만 있는 키워드는 남는다
    const onlyRecord = [JSON.stringify({ questions: ['의료용인가요?'] })];
    expect(quoteKeywords(customer, onlyRecord, lists, cleared)).toEqual([
      '의료',
    ]);
    // 고객 글 한 곳이라도 남으면 해석 기록 안의 것도 남는다
    expect(
      quoteKeywords([...customer, '식품 용기'], record, lists, cleared),
    ).toEqual(['식품']);
    // 따로 쓰인 금지 키워드는 고객 글의 판정과 상관없이 남는다
    const nature = await reviewKeywords(
      new FakeJudge(irrelevant),
      ['무기질 화분'],
      lists,
    );
    expect(
      quoteKeywords(
        ['무기질 화분'],
        [JSON.stringify({ questions: ['무기 모양인가요?'] })],
        lists,
        clearedKeys([{ keywordChecks: nature.keywordChecks }]),
      ),
    ).toEqual(['무기']);
  });

  it('견적 받기: 사양서에서 "그 뜻 맞음"으로 남은 키워드는 고객 글 쪽이 모두 풀려도 남긴다 (MR !331 리뷰 P3 후속)', async () => {
    const customer = ['책상에 놓을 작은 장식품이에요'];
    const spec = ['용도: 식품과 직접 닿는 용기로 사용합니다'];
    // 해석 회차: 고객 글·사양서를 함께 판정한다. 장식품의 식품은 아님, 사양서의 식품은 맞음
    const round = await reviewKeywords(
      new FakeJudge((questions) => ({
        checks: questions.map((q) => ({
          id: q.id,
          relevant: !q.snippet.includes('장식품'),
          reason_ko: '판정',
        })),
      })),
      [...customer, ...spec],
      lists,
    );
    expect(round.flaggedKeywords).toEqual(['식품']);
    const result = {
      questions: [],
      flaggedKeywords: round.flaggedKeywords,
      keywordChecks: round.keywordChecks,
    };
    // 견적 받기의 고객 글 목록에는 사양서 글이 없다. 해석 기록(JSON)의 "식품"은 고객 글 쪽 해제에 끌려 풀린다
    const record = [JSON.stringify(withoutKeywordChecks(result))];
    const cleared = clearedKeys([result]);
    expect(quoteKeywords(customer, record, lists, cleared)).toEqual([]);
    // 해석 회차가 남긴 키워드를 더하면 남는다
    expect(
      quoteKeywords(
        customer,
        record,
        lists,
        cleared,
        recordedKeywords([result], lists),
      ),
    ).toEqual(['식품']);
  });

  it('해석 기록의 flaggedKeywords는 모든 회차를 합치고 정책 목록에 있는 것만 받는다', () => {
    expect(
      recordedKeywords(
        [
          { flaggedKeywords: ['총기', '없는키워드'] },
          { flaggedKeywords: [] },
          { flaggedKeywords: '식품' },
          { flaggedKeywords: [1, '의료'] },
          { flaggedKeywords: ['식품'] },
          null,
          {},
        ],
        lists,
      ),
    ).toEqual(['총기', '식품']);
    // 정책 순서(주의 → 금지)로 돌려준다
    expect(quoteKeywords([], [], lists, new Set(), ['총기', '식품'])).toEqual([
      '식품',
      '총기',
    ]);
  });

  it('해석 기록을 다시 훑을 때 판정 자체는 뺀다', () => {
    expect(
      withoutKeywordChecks({
        flaggedKeywords: [],
        keywordChecks: [{ keyword: '식품' }],
        keywordJudge: { status: 'JUDGED' },
      }),
    ).toEqual({ flaggedKeywords: [] });
  });
});
