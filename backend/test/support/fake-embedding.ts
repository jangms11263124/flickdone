import { ShapeEmbeddingProvider } from '../../src/quotes/quote-rag.service';

/** 가짜 임베딩 제공자. reset()하면 정한 버전·벡터를 돌려주고, 테스트가 버전·응답을 바꿔 실패를 흉내 낸다 */
export class FakeEmbedding extends ShapeEmbeddingProvider {
  embeddingVersion: string | null;
  embedShape = jest.fn<
    Promise<{ vector: number[]; embeddingVersion: string } | null>,
    [Record<string, number>, AbortSignal]
  >();

  constructor(
    private readonly version: string,
    private readonly vector: number[],
  ) {
    super();
    this.embeddingVersion = version;
  }

  reset() {
    this.embeddingVersion = this.version;
    this.embedShape.mockReset();
    this.embedShape.mockResolvedValue({
      vector: this.vector,
      embeddingVersion: this.version,
    });
  }
}
