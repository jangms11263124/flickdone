import type { OrderStatusEventPage, OrderTimelineSource } from '../types';

// 테스트 전용 샘플 상태 이력. 주문번호별 시나리오(ORD-SAMPLE-…)를 가짜 source로 읽어 타임라인·이력 표 화면 상태를 확인한다.
// 화면(운영 코드)에서는 쓰지 않는다. 실제 주문은 apiOrderTimelineSource로 읽는다.

type SampleEvent = Extract<
  OrderStatusEventPage['items'][number],
  { actorType: string }
>;
type Draft = Pick<SampleEvent, 'fromStatus' | 'toStatus' | 'occurredAt'> &
  Partial<Omit<SampleEvent, 'seq'>>;

/** 반영된 웹 요청·운영자 처리를 기본값으로, 시나리오마다 다른 값만 적는다. seq는 적은 순서다. */
function events(drafts: Draft[]): SampleEvent[] {
  return drafts.map((draft, index): SampleEvent => ({
    applied: true,
    notAppliedReason: null,
    isRollback: false,
    rollbackItemNos: null,
    reason: null,
    source: 'WEB',
    actorType: 'OPERATOR',
    fault: null,
    remakeChargeKrw: null,
    remakeDueDate: null,
    recordedAt: draft.occurredAt,
    ...draft,
    seq: index + 1,
  }));
}

const RECEIVED: Draft = {
  fromStatus: null,
  toStatus: 'RECEIVED',
  occurredAt: '2026-11-01T01:00:00Z',
  actorType: 'CUSTOMER',
};
const REVIEWING: Draft = {
  fromStatus: 'RECEIVED',
  toStatus: 'REVIEWING',
  occurredAt: '2026-11-01T02:10:00Z',
  reason: '결제 확인과 파일 최종 점검을 시작합니다.',
};
const QUEUED: Draft = {
  fromStatus: 'REVIEWING',
  toStatus: 'QUEUED',
  occurredAt: '2026-11-01T03:20:00Z',
};
const PRINTING: Draft = {
  fromStatus: 'QUEUED',
  toStatus: 'PRINTING',
  occurredAt: '2026-11-01T05:00:00Z',
  source: 'MES',
  actorType: 'EXTERNAL',
};
const COMPLETED: Draft = {
  fromStatus: 'PRINTING',
  toStatus: 'COMPLETED',
  occurredAt: '2026-11-02T01:30:00Z',
  source: 'MES',
  actorType: 'EXTERNAL',
};

/** 실제 고객 정보가 없는 OpenAPI 응답 형태의 샘플. 주문번호로 시나리오를 고른다. */
const SCENARIOS: Record<string, SampleEvent[]> = {
  'ORD-SAMPLE-SHIPPED': events([
    RECEIVED,
    REVIEWING,
    QUEUED,
    PRINTING,
    COMPLETED,
    {
      fromStatus: 'COMPLETED',
      toStatus: 'SHIPPED',
      occurredAt: '2026-11-02T06:40:00Z',
    },
  ]),
  'ORD-SAMPLE-PRINTING': events([RECEIVED, REVIEWING, QUEUED, PRINTING]),
  'ORD-SAMPLE-CANCELLED': events([
    RECEIVED,
    REVIEWING,
    {
      fromStatus: 'REVIEWING',
      toStatus: 'CANCELLED',
      occurredAt: '2026-11-01T04:00:00Z',
      actorType: 'CUSTOMER',
      reason: '주문 조건을 다시 정하고 싶어요.',
    },
  ]),
  'ORD-SAMPLE-REJECTED': events([
    RECEIVED,
    REVIEWING,
    {
      fromStatus: 'REVIEWING',
      toStatus: 'REJECTED',
      occurredAt: '2026-11-01T04:30:00Z',
      reason: '벽 두께가 제작 기준보다 얇아 출력할 수 없어요.',
    },
  ]),
  // 회사 귀책 되돌림 뒤 늦게 도착한 MES 보고와 중복 보고(미반영), 이어서 고객 귀책 되돌림(추가 청구·새 납기)
  'ORD-SAMPLE-REMAKE': events([
    RECEIVED,
    REVIEWING,
    QUEUED,
    PRINTING,
    {
      fromStatus: 'PRINTING',
      toStatus: 'PRINTING',
      occurredAt: '2026-11-01T05:00:05Z',
      recordedAt: '2026-11-01T05:00:07Z',
      source: 'MES',
      actorType: 'EXTERNAL',
      applied: false,
      notAppliedReason: 'DUPLICATE',
    },
    COMPLETED,
    {
      fromStatus: 'COMPLETED',
      toStatus: 'QUEUED',
      occurredAt: '2026-11-02T03:00:00Z',
      isRollback: true,
      fault: 'COMPANY',
      reason: '표면 품질이 기준에 못 미쳐 다시 제작합니다.',
    },
    {
      fromStatus: 'QUEUED',
      toStatus: 'PRINTING',
      occurredAt: '2026-11-02T02:00:00Z',
      recordedAt: '2026-11-02T03:30:00Z',
      source: 'MES',
      actorType: 'EXTERNAL',
      applied: false,
      notAppliedReason: 'LATE',
    },
    {
      fromStatus: 'QUEUED',
      toStatus: 'PRINTING',
      occurredAt: '2026-11-02T06:00:00Z',
      source: 'MES',
      actorType: 'EXTERNAL',
    },
    {
      fromStatus: 'PRINTING',
      toStatus: 'QUEUED',
      occurredAt: '2026-11-03T01:20:00Z',
      isRollback: true,
      rollbackItemNos: ['ORD-SAMPLE-REMAKE-01', 'ORD-SAMPLE-REMAKE-03'],
      fault: 'CUSTOMER',
      remakeChargeKrw: 84_000,
      remakeDueDate: '2026-11-14',
      reason: '확인하신 최소 벽 두께 경고 항목이 원인이라 다시 제작합니다.',
    },
  ]),
  'ORD-SAMPLE-EMPTY': [],
};
/** 불러오기 실패 화면을 보기 위한 주문번호 */
const FAILING_ORDER_NO = 'ORD-SAMPLE-ERROR';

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

export const sampleOrderTimelineSource: OrderTimelineSource = {
  events(orderNo, { page, size }, signal) {
    return sampleResponse(signal, (): OrderStatusEventPage => {
      if (orderNo === FAILING_ORDER_NO) {
        throw new Error('상태 이력을 불러오지 못했습니다.');
      }
      if (!Object.hasOwn(SCENARIOS, orderNo)) {
        throw new Error('주문을 찾을 수 없습니다.');
      }
      const all = SCENARIOS[orderNo];
      const start = (page - 1) * size;
      return {
        items: all.slice(start, start + size),
        page,
        size,
        total: all.length,
      };
    });
  },
};
