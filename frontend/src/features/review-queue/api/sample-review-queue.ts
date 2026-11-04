import type {
  ReviewQueueSource,
  ReviewTaskDetail,
  ReviewTaskPage,
  ReviewTaskStatus,
} from '../types';
import { REVIEW_REASONS } from '../utils/review-queue-url';

const REASON_CODES = Object.keys(REVIEW_REASONS);
const QUOTE_REASONS = new Set([
  'HIGH_AMOUNT',
  'DUE_DATE_TOO_SHORT',
  'KEYWORD',
  'PROHIBITED_KEYWORD',
  'AI_UNRESOLVED',
  'MANUAL_PRICE_CHANGE',
]);

/** 실제 고객 정보가 없는 OpenAPI 응답 형태의 샘플. OPEN 24건으로 2페이지를 검증한다. */
const SAMPLE_TASKS: ReviewTaskDetail[] = Array.from(
  { length: 30 },
  (_, index) => {
    const no = String(index + 1).padStart(3, '0');
    const status: ReviewTaskStatus =
      index < 24
        ? 'OPEN'
        : index < 26
          ? 'APPROVED'
          : index < 28
            ? 'ADJUSTED'
            : 'REJECTED';
    const code = REASON_CODES[index % REASON_CODES.length];
    const codes = index === 0 ? [code, 'HIGH_AMOUNT'] : [code];
    const uncomputed =
      code === 'ANALYSIS_FAILED' || code === 'UNKNOWN_MATERIAL_OR_FINISH';
    const analysisFailed = code === 'ANALYSIS_FAILED';
    const quantity = code === 'QUANTITY_LIMIT' ? 100 : 10;
    const total = uncomputed
      ? null
      : codes.includes('HIGH_AMOUNT')
        ? 3_200_000
        : 184_000;
    const createdAt = new Date(
      Date.UTC(2026, 10, 2, 0, index * 10),
    ).toISOString();
    const resolved = status !== 'OPEN';
    return {
      taskId: `sample-review-${no}`,
      status,
      reasons: codes.map((reason) => ({
        code: reason,
        detail: REVIEW_REASONS[reason as keyof typeof REVIEW_REASONS],
        ...(!QUOTE_REASONS.has(reason) ? { itemNo: 1 } : {}),
      })),
      expectedReplyAt: index === 1 ? null : '2026-11-03T09:00:00Z',
      createdAt,
      resolvedAt: resolved ? '2026-11-03T02:00:00Z' : null,
      resolutionNote: resolved ? '샘플 검토 메모입니다.' : null,
      rejectionReason:
        status === 'REJECTED' ? '제작 조건을 다시 확인해주세요.' : null,
      quote: {
        quoteNo: `Q-20261102-${no}`,
        status:
          status === 'OPEN'
            ? 'IN_REVIEW'
            : status === 'REJECTED'
              ? 'REJECTED'
              : 'QUOTED',
        customer: {
          userId: `sample-customer-${no}`,
          name: index === 1 ? null : `샘플 고객 ${no}`,
          email: `sample-${no}@example.com`,
        },
        requestText: '조립용 부품입니다. 제작 조건을 확인해주세요.',
        customerNote: index % 2 === 0 ? '표면 품질을 확인해주세요.' : null,
        needsReview: true,
      },
      revision: {
        revisionNo: 1,
        createdByType: 'CUSTOMER',
        requestedDueDate: index % 2 === 0 ? '2026-11-10' : null,
      },
      items: [
        {
          itemNo: 1,
          file: {
            fileId: `sample-file-${no}`,
            name: `housing_${no}.stl`,
            unit: 'MM',
            status: 'UPLOADED',
            deleted: false,
          },
          analysis: {
            status: analysisFailed ? 'FAILED' : 'SUCCEEDED',
            failureReason: analysisFailed ? 'WORKER_ERROR' : null,
            error: analysisFailed ? '분석 결과를 확인하지 못했습니다.' : null,
          },
          calcStatus: uncomputed ? 'NOT_COMPUTED' : 'COMPUTED',
          pricingSource: uncomputed ? null : 'ENGINE',
          options: {
            materialCode: uncomputed ? null : 'ABS_LIKE',
            layerHeightMm: 0.05,
            quantity,
            finishCodes: [],
            orientation: uncomputed ? null : 'ORIGINAL',
          },
          requestedMaterialText:
            code === 'UNKNOWN_MATERIAL_OR_FINISH' ? '내열성이 좋은 재질' : null,
          requestedFinishText: null,
          price:
            total === null
              ? null
              : {
                  unitPrice: total / quantity,
                  quantityDiscountRate: 1,
                  lineFixedCost: 0,
                  lineTotal: total,
                  materialCost: total / 4,
                  machineCost: total / 4,
                  finishCost: 0,
                  ragTimeFactor: 1,
                  ragMaterialFactor: 1,
                  cost: total / 2,
                  marginRate: 1,
                  margin: total / 2,
                },
          leadTimeBusinessDays: uncomputed ? null : 5,
          dfm: {
            verdict: uncomputed ? null : code === 'DFM_FAIL' ? 'FAIL' : 'PASS',
            checks: [],
          },
          ragMatches: [],
        },
      ],
      summary: {
        itemsTotal: total,
        total,
        vat: total === null ? null : total * 0.1,
        totalWithVat: total === null ? null : total + Math.round(total * 0.1),
        leadTimeBusinessDays: uncomputed ? null : 5,
        dfmVerdict: uncomputed ? null : code === 'DFM_FAIL' ? 'FAIL' : 'PASS',
      },
      aiCalls: [],
    };
  },
);

/** 샘플에서도 비동기 로딩·요청 취소를 거친다. 전역 fetch나 공통 API 모듈은 바꾸지 않는다. */
function sampleResponse<T>(signal: AbortSignal, read: () => T): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      reject(new DOMException('요청이 취소되었습니다.', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      try {
        resolve(structuredClone(read()));
      } catch (error) {
        reject(error);
      }
    }, 200);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
}

export const sampleReviewQueueSource: ReviewQueueSource = {
  list(query, signal) {
    return sampleResponse(signal, (): ReviewTaskPage => {
      const filtered = SAMPLE_TASKS.filter(
        (task) =>
          task.status === query.status &&
          (!query.reason ||
            task.reasons.some(({ code }) => code === query.reason)),
      ).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const start = (query.page - 1) * query.size;
      return {
        items: filtered.slice(start, start + query.size).map((task) => ({
          taskId: task.taskId,
          quoteNo: task.quote.quoteNo,
          status: task.status,
          reasonCodes: [...new Set(task.reasons.map(({ code }) => code))],
          reviewItemNos: [
            ...new Set(
              task.reasons.flatMap(({ itemNo }) =>
                itemNo === undefined ? [] : [itemNo],
              ),
            ),
          ],
          total: task.summary.total,
          expectedReplyAt: task.expectedReplyAt,
          createdAt: task.createdAt,
        })),
        page: query.page,
        size: query.size,
        total: filtered.length,
      };
    });
  },
  detail(taskId, signal) {
    return sampleResponse(signal, () => {
      const task = SAMPLE_TASKS.find((item) => item.taskId === taskId);
      if (!task) throw new Error('검토 건을 찾을 수 없습니다.');
      return task;
    });
  },
};
