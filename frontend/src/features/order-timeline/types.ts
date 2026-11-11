import type { OrderStatus } from '@/components/status/status-display';
import type { ApiResponse } from '@/shared/types/api';

export type OrderStatusEventPage = ApiResponse<
  '/orders/{orderNo}/status-events',
  'get'
>;
type StaffStatusEvent = Extract<
  OrderStatusEventPage['items'][number],
  { actorType: string }
>;

export type ActorType = StaffStatusEvent['actorType'];
export type RemakeFault = NonNullable<StaffStatusEvent['fault']>;
export type NotAppliedReason = NonNullable<
  StaffStatusEvent['notAppliedReason']
>;

/** 고객·운영자 응답 모양. MES 응답은 작업자·귀책·청구가 빠져 있어 loadStatusEvents가 빈 값으로 채운다. */
export type StatusEvent = Omit<StaffStatusEvent, 'actorType'> & {
  actorType: ActorType | null;
};

export type StatusEventQuery = { page: number; size: number };

/** 고객 화면의 지금 단계: 주문 상세가 아는 지금 상태와 그 이름(목록 칩 · 제목과 같은 말, customerOrderWords) */
export type CurrentStep = { status: OrderStatus; label: string };

/** 49는 샘플 응답으로 검증한다. 실제 API 연결(58·65) 때 이 경계의 구현을 교체한다. */
export interface OrderTimelineSource {
  events(
    orderNo: string,
    query: StatusEventQuery,
    signal: AbortSignal,
  ): Promise<OrderStatusEventPage>;
}
