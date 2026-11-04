import type { Db } from '../db/drizzle.module';
import { QuoteRagService, ShapeEmbeddingProvider } from './quote-rag.service';

class FakeProvider extends ShapeEmbeddingProvider {
  embeddingVersion: string | null = 'v2';
  embedShape = jest.fn<
    Promise<{ vector: number[]; embeddingVersion: string } | null>,
    [Record<string, number>, AbortSignal]
  >();
}

/** 임베딩 생성 규칙 (docs/erd.md 3.13·3.15). 미리보기·견적과 분석 완료 후처리가 같이 쓴다 */
describe('QuoteRagService 임베딩', () => {
  let provider: FakeProvider;
  let rag: QuoteRagService;
  const features = { volume: 1000 };
  const signal = () => new AbortController().signal;

  beforeEach(() => {
    provider = new FakeProvider();
    rag = new QuoteRagService({} as Db, provider);
  });

  it('needsEmbedding: 특징값이 있고 활성 버전 임베딩이 없을 때만', () => {
    const row = { features, embedding: [1, 0], embeddingVersion: 'v1' };
    expect(rag.needsEmbedding(row)).toBe(true);
    expect(rag.needsEmbedding({ ...row, embedding: null })).toBe(true);
    expect(rag.needsEmbedding({ ...row, embeddingVersion: 'v2' })).toBe(false);
    expect(rag.needsEmbedding({ ...row, features: null })).toBe(false);
    provider.embeddingVersion = null; // 활성 버전이 없으면 만들 수 없다
    expect(rag.needsEmbedding(row)).toBe(false);
  });

  it('createEmbedding: 활성 버전의 쓸 수 있는 벡터만 돌려준다', async () => {
    provider.embedShape.mockResolvedValueOnce({
      vector: [0.6, 0.8],
      embeddingVersion: 'v2',
    });
    expect(await rag.createEmbedding(features, signal())).toEqual({
      vector: [0.6, 0.8],
      embeddingVersion: 'v2',
    });
    expect(provider.embedShape).toHaveBeenCalledWith(
      features,
      expect.any(AbortSignal),
    );
  });

  it('L3: saveEmbedding은 검증한 버전 그대로 저장한다 (그사이 활성 버전을 다시 읽지 않음)', async () => {
    const returning = jest.fn().mockResolvedValue([{ id: 'mesh-1' }]);
    const where = jest.fn().mockReturnValue({ returning });
    const set = jest.fn().mockReturnValue({ where });
    const db = { update: () => ({ set }) } as unknown as Pick<Db, 'update'>;
    provider.embeddingVersion = 'v3';
    await expect(
      rag.saveEmbedding(
        db,
        { id: 'mesh-1', features },
        { vector: [0.6, 0.8], embeddingVersion: 'v2' },
      ),
    ).resolves.toBe(true);
    expect(set).toHaveBeenCalledWith({
      embedding: [0.6, 0.8],
      embeddingVersion: 'v2',
    });
  });

  it.each([
    ['다른 버전', { vector: [0.6, 0.8], embeddingVersion: 'v1' }],
    ['0 벡터', { vector: [0, 0], embeddingVersion: 'v2' }],
    ['빈 벡터', { vector: [], embeddingVersion: 'v2' }],
    ['NaN', { vector: [Number.NaN, 1], embeddingVersion: 'v2' }],
    ['결과 없음', null],
  ])('createEmbedding: %s면 null', async (_, result) => {
    provider.embedShape.mockResolvedValueOnce(result);
    expect(await rag.createEmbedding(features, signal())).toBeNull();
  });

  it('createEmbedding: 제공자 오류·활성 버전 없음이면 null', async () => {
    provider.embedShape.mockRejectedValueOnce(new Error('AI down'));
    expect(await rag.createEmbedding(features, signal())).toBeNull();
    provider.embeddingVersion = null;
    expect(await rag.createEmbedding(features, signal())).toBeNull();
    expect(provider.embedShape).toHaveBeenCalledTimes(1);
  });

  it('8: 제공자가 signal을 무시해도 기한이 되면 null로 돌아온다', async () => {
    provider.embedShape.mockReturnValueOnce(new Promise(() => undefined));
    const controller = new AbortController();
    const pending = rag.createEmbedding(features, controller.signal);
    controller.abort();
    expect(await pending).toBeNull();
    // 이미 중단된 signal이면 부르지 않는다
    expect(await rag.createEmbedding(features, controller.signal)).toBeNull();
    expect(provider.embedShape).toHaveBeenCalledTimes(1);
  });
});
