import type { OrderStatus } from '@/components/status/status-display';
import { formatKstDate, formatMonthDay } from '@/lib/format';
import type { StatusEvent } from '../types';

/**
 * 07 진행 상황 바의 다섯 칸 (QA 후속 2026-11-13). 주문 상태 여러 개를 고객이 알아볼 큰 단계로 묶는다.
 * - 주문서 확인 중: 접수(입금 대기 · 입금 확인) · 파일 확인 · 출력 대기
 * - 수령 완료: 받았는지 알려 주는 상태가 아직 없어 켜지지 않는다(받은 것을 기록하게 되면 statuses에 더한다)
 */
export const PROGRESS_STEPS: readonly {
  label: string;
  statuses: readonly OrderStatus[];
}[] = [
  { label: '주문서 확인 중', statuses: ['RECEIVED', 'REVIEWING', 'QUEUED'] },
  { label: '제작 중', statuses: ['PRINTING'] },
  { label: '제작 완료', statuses: ['COMPLETED'] },
  { label: '배송 중', statuses: ['SHIPPED'] },
  { label: '수령 완료', statuses: [] },
];

/** 바로 보일 수 있는 상태인지. 취소 · 반려처럼 단계 밖으로 끝난 주문은 바 대신 예전 목록을 쓴다 */
export function progressIndex(status: OrderStatus): number {
  return PROGRESS_STEPS.findIndex((step) => step.statuses.includes(status));
}

/** 고객 '자세한 이력'에서 한 줄로 묶는 단계. 접수 · 파일 확인 · 출력 대기는 '주문 접수' 한 줄이다 */
const HISTORY_LABEL: Partial<Record<OrderStatus, string>> = {
  RECEIVED: '주문 접수',
  REVIEWING: '주문 접수',
  QUEUED: '주문 접수',
  PRINTING: '제작 중',
  COMPLETED: '제작 완료',
  SHIPPED: '발송 완료',
  CANCELLED: '주문 취소',
  REJECTED: '진행 불가',
};

export type HistoryRow = {
  event: StatusEvent;
  label: string;
  /** 사유 · 재제작 범위처럼 고객이 알아야 할 덧붙임을 보일 줄(취소 · 진행 불가 · 다시 만들기) */
  withNotes: boolean;
};

/**
 * 고객 '자세한 이력' 줄 (QA 후속 2026-11-13): 상태 바뀜마다 한 줄이면 '접수 → 파일 확인 중 → 출력 대기'처럼 자잘해서,
 * 큰 단계(주문 접수 · 제작 중 · 제작 완료 · 발송 완료 · 주문 취소 · 진행 불가)에 처음 들어온 때만 한 줄씩 둔다.
 * 반영되지 않은 기록은 고객에게 쓸모가 없어 뺀다. 재제작으로 되돌아가면 '다시 만들기'로 한 줄을 둔다
 */
export function customerHistoryRows(
  events: readonly StatusEvent[],
): HistoryRow[] {
  const rows: HistoryRow[] = [];
  let last: string | null = null;
  for (const event of events) {
    if (!event.applied) continue;
    const label = HISTORY_LABEL[event.toStatus];
    if (!label) continue;
    if (event.isRollback) {
      rows.push({ event, label: '다시 만들기', withNotes: true });
      last = label;
      continue;
    }
    if (label === last) continue;
    rows.push({
      event,
      label,
      withNotes:
        event.toStatus === 'CANCELLED' || event.toStatus === 'REJECTED',
    });
    last = label;
  }
  return rows;
}

export type ProgressStep = {
  label: string;
  state: 'done' | 'current' | 'upcoming';
  /** 그 단계에 들어온 날('11월 12일'). 지난 · 지금 단계만, 반영된 이력이 없으면 null */
  date: string | null;
};

/** 지금 단계(index)를 기준으로 i번째 단계가 지났는지 · 지금인지 · 남았는지 */
function stepState(i: number, index: number): ProgressStep['state'] {
  if (i < index) return 'done';
  return i === index ? 'current' : 'upcoming';
}

/**
 * 지금 상태로 다섯 칸의 상태를 정하고, 지난 · 지금 칸에는 그 단계에 마지막으로 들어온 날을 붙인다.
 * 재제작으로 앞 단계로 돌아가면 그 단계가 다시 '현재'이고, 날짜는 돌아온 날이다
 */
export function progressSteps(
  status: OrderStatus,
  events: readonly StatusEvent[],
): ProgressStep[] {
  const index = progressIndex(status);
  return PROGRESS_STEPS.map((step, i) => {
    const state = stepState(i, index);
    const entered =
      state === 'upcoming'
        ? undefined
        : events.findLast(
            (event) =>
              event.applied &&
              step.statuses.includes(event.toStatus) &&
              !step.statuses.includes(event.fromStatus as OrderStatus),
          );
    return {
      label: step.label,
      state,
      date: entered ? formatMonthDay(formatKstDate(entered.occurredAt)) : null,
    };
  });
}
