import { Logger } from '@nestjs/common';
import type { Db } from '../db/drizzle.module';
import { QuoteRagService } from '../quotes/quote-rag.service';
import {
  SHAPE_EMBEDDING_VERSION,
  SHAPE_VECTOR_COMPONENTS,
  ShapeFeatureEmbeddingProvider,
  shapeVector,
} from './shape-embedding';

/** 공식 형상표 SHP-001(10mm 정육면체)과 같은 키·단위 (print_history.features) */
const cube = {
  bboxXMm: 10,
  bboxYMm: 10,
  bboxZMm: 10,
  volumeMm3: 1000,
  surfaceAreaMm2: 600,
  overhangRatio: 0,
};
const plate = {
  bboxXMm: 80,
  bboxYMm: 40,
  bboxZMm: 4,
  volumeMm3: 12800,
  surfaceAreaMm2: 7360,
  overhangRatio: 0,
};

function vectorOf(features: Record<string, unknown>): number[] {
  const result = shapeVector(features);
  if (!result.ok) throw new Error(result.reason);
  return result.vector;
}
function cosine(a: number[], b: number[]): number {
  const dot = a.reduce((s, x, i) => s + x * b[i]!, 0);
  const norm = (v: number[]) => Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return dot / (norm(a) * norm(b));
}

describe('114 형상 특징 벡터', () => {
  it('8차원·결정적이고 버전은 코드 상수다', () => {
    const v = vectorOf(cube);
    expect(v).toHaveLength(SHAPE_VECTOR_COMPONENTS.length);
    expect(v).toHaveLength(8);
    expect(vectorOf({ ...cube })).toEqual(v);
    expect(v.every(Number.isFinite)).toBe(true);
    expect(SHAPE_EMBEDDING_VERSION).toBe('shape-feature-v1');
  });

  it('바닥면에서 돌린 형상(X·Y 교환)은 같은 벡터, Z와 바꾸면 다른 벡터다', () => {
    const turned = { ...plate, bboxXMm: 40, bboxYMm: 80 };
    expect(vectorOf(turned)).toEqual(vectorOf(plate));
    const laidUp = { ...plate, bboxXMm: 4, bboxZMm: 80 };
    expect(vectorOf(laidUp)).not.toEqual(vectorOf(plate));
  });

  it('비슷한 형상은 유사도가 높고 다른 형상은 낮다', () => {
    const cube11 = {
      ...cube,
      bboxXMm: 11,
      bboxYMm: 11,
      bboxZMm: 11,
      volumeMm3: 1331,
      surfaceAreaMm2: 726,
    };
    const overhanging = { ...plate, overhangRatio: 0.4 };
    expect(cosine(vectorOf(cube), vectorOf(cube11))).toBeGreaterThan(0.95);
    expect(cosine(vectorOf(cube), vectorOf(plate))).toBeLessThan(0.5);
    expect(cosine(vectorOf(plate), vectorOf(overhanging))).toBeLessThan(0.8);
  });

  it('크기만 바뀌면 오버행·채움·조밀도 성분은 그대로다', () => {
    const k = 3;
    const scaled = {
      bboxXMm: 10 * k,
      bboxYMm: 10 * k,
      bboxZMm: 10 * k,
      volumeMm3: 1000 * k ** 3,
      surfaceAreaMm2: 600 * k ** 2,
      overhangRatio: 0,
    };
    const a = vectorOf(cube);
    const b = vectorOf(scaled);
    for (const i of [5, 6, 7]) expect(b[i]).toBeCloseTo(a[i]!, 12);
    for (const i of [0, 1, 2, 3, 4]) expect(b[i]).toBeGreaterThan(a[i]!);
  });

  it('누락·숫자 아님·범위 밖을 구분하고 0으로 메우지 않는다', () => {
    const missing: Record<string, unknown> = { ...cube };
    delete missing.volumeMm3;
    expect(shapeVector(missing)).toEqual({
      ok: false,
      reason: 'MISSING_FEATURE',
      key: 'volumeMm3',
    });
    expect(shapeVector({ ...cube, bboxZMm: null })).toMatchObject({
      reason: 'MISSING_FEATURE',
      key: 'bboxZMm',
    });
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, '10', true])
      expect(shapeVector({ ...cube, bboxXMm: bad })).toMatchObject({
        reason: 'NON_FINITE_FEATURE',
        key: 'bboxXMm',
      });
    for (const bad of [0, -1])
      expect(shapeVector({ ...cube, surfaceAreaMm2: bad })).toMatchObject({
        reason: 'OUT_OF_RANGE_FEATURE',
        key: 'surfaceAreaMm2',
      });
    for (const bad of [-0.01, 1.01])
      expect(shapeVector({ ...cube, overhangRatio: bad })).toMatchObject({
        reason: 'OUT_OF_RANGE_FEATURE',
        key: 'overhangRatio',
      });
    expect(shapeVector({ ...cube, overhangRatio: 1 }).ok).toBe(true);
  });

  it('필요한 6개 키 외의 값은 쓰지 않는다', () => {
    expect(vectorOf({ ...cube, triangleCount: 12, note: 'x' })).toEqual(
      vectorOf(cube),
    );
  });

  describe('제공자 계약 (api.md 12.2)', () => {
    const provider = new ShapeFeatureEmbeddingProvider();

    it('같은 버전과 벡터를 돌려준다', async () => {
      await expect(
        provider.embedShape(cube, new AbortController().signal),
      ).resolves.toEqual({
        vector: vectorOf(cube),
        embeddingVersion: SHAPE_EMBEDDING_VERSION,
      });
    });

    it('끊긴 요청과 잘못된 특징값은 null이다', async () => {
      const stopped = new AbortController();
      stopped.abort();
      await expect(provider.embedShape(cube, stopped.signal)).resolves.toBe(
        null,
      );
      await expect(
        provider.embedShape(
          { ...cube, overhangRatio: Number.NaN },
          new AbortController().signal,
        ),
      ).resolves.toBe(null);
    });

    it('실패 사유와 키는 경고 로그로 남기고 값은 남기지 않는다', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      try {
        await provider.embedShape(
          { ...cube, overhangRatio: 1.2345 },
          new AbortController().signal,
        );
        expect(warn).toHaveBeenCalledTimes(1);
        const message = String(warn.mock.calls[0]?.[0]);
        expect(message).toContain('OUT_OF_RANGE_FEATURE');
        expect(message).toContain('overhangRatio');
        expect(message).not.toContain('1.2345');
      } finally {
        warn.mockRestore();
      }
    });

    it('QuoteRagService가 버전·벡터 검사를 통과시켜 저장 대상으로 받는다', async () => {
      const rag = new QuoteRagService({} as Db, provider);
      expect(rag.activeVersion).toBe(SHAPE_EMBEDDING_VERSION);
      await expect(
        rag.createEmbedding(cube, new AbortController().signal),
      ).resolves.toEqual({
        vector: vectorOf(cube),
        embeddingVersion: SHAPE_EMBEDDING_VERSION,
      });
      expect(
        rag.needsEmbedding({
          features: cube,
          embedding: null,
          embeddingVersion: null,
        }),
      ).toBe(true);
    });
  });
});
