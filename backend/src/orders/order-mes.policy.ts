import type { orders } from '../db/schema';
import { FINAL_ORDER_STATUSES } from './order-final-status';

type Status = (typeof orders.$inferSelect)['status'];

/** 진행 순서 (ERD 6.7). 끝난 상태(취소·반려)는 순서에 없다 */
const PROGRESS: readonly Status[] = [
  'RECEIVED',
  'REVIEWING',
  'QUEUED',
  'PRINTING',
  'COMPLETED',
  'SHIPPED',
];
/** MES가 보고할 수 있는 상태. 되돌림(RECEIVED·REVIEWING·QUEUED)은 409 */
export const MES_TARGETS: readonly Status[] = [
  'PRINTING',
  'COMPLETED',
  'SHIPPED',
];
const FINAL = new Set<Status>(FINAL_ORDER_STATUSES);

export type MesDecision = 'APPLY' | 'DUPLICATE' | 'LATE' | 'INVALID';

/**
 * MES 요청 판정표 (api.md 7장, ERD 6.7). `early` = 보고 시각(occurredAt)이 마지막 적용 시각보다 이르다.
 * INVALID는 409 INVALID_STATUS_TRANSITION(기록 없음), DUPLICATE·LATE는 기록만 하고 상태를 바꾸지 않는다
 */
export function mesDecision(
  current: Status,
  toStatus: Status,
  early: boolean,
): MesDecision {
  if (!MES_TARGETS.includes(toStatus)) return 'INVALID';
  if (current === toStatus) return 'DUPLICATE';
  if (FINAL.has(current)) return 'INVALID';
  const from = PROGRESS.indexOf(current);
  const to = PROGRESS.indexOf(toStatus);
  if (to < from) return 'INVALID';
  if (early) return 'LATE';
  return to === from + 1 ? 'APPLY' : 'INVALID';
}
