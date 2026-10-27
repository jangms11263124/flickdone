import { samplePricingPolicy } from '../../test/support/pricing-policy.sample';
import { unresolvedMaterialCases } from '../../test/support/quote-review-cases';
import {
  calculateQuoteResult,
  type CalculationItem,
} from './quote-calculation';

function unresolvedItem(
  unknownMaterial: boolean,
  complete: boolean,
): CalculationItem {
  const now = new Date('2026-10-27T00:00:00Z');
  return {
    item: {
      id: 'item-1',
      quoteId: 'quote-1',
      itemNo: 1,
      fileId: 'file-1',
      materialCode: null,
      quantity: 50,
      finishCodes: [],
      layerHeightMm: null,
      requestedMaterialText: unknownMaterial ? '마스터에 없는 재질' : null,
      requestedFinishText: null,
      draftOptions: null,
      addedAt: now,
      removedAt: null,
    },
    file: {
      id: 'file-1',
      publicId: 'fil_fixture',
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
    },
    analysis: null,
    dfm: null,
    analysisComplete: complete,
    analysisStatus: 'SUCCEEDED',
    rag: { available: false, embeddingVersion: null, matches: [] },
  };
}

describe('견적 검토 사유에서 분석 완료와 재질 확정을 구분한다', () => {
  it.each(unresolvedMaterialCases)(
    '미등록 재질=$unknown, 분석 완료=$complete의 사유 목록을 정확히 보존한다',
    ({ unknown, complete, reasons }) => {
      const result = calculateQuoteResult(
        samplePricingPolicy,
        '2026-10-27',
        null,
        [unresolvedItem(unknown, complete)],
        !unknown,
        [],
      );
      expect(result.reasons).toEqual(reasons);
      expect(result.items[0]?.response).toMatchObject({
        calcStatus: 'NOT_COMPUTED',
        price: null,
        dfm: { verdict: null, checks: [] },
      });
      expect(result.summary.partial).toBe(true);
    },
  );
});
