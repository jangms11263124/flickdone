import {
  clearedKeys,
  KeywordJudge,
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
