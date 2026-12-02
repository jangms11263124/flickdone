import { describe, expect, it } from 'vitest';
import type { StatsSummary } from '../api/stats-api';
import {
  DASHBOARD_STATUSES,
  hasNoOrders,
  isQuietPeriod,
  ordersOfStatusHref,
} from './stats-display';

/** UTF-16 코드 단위 순서(기본 sort와 같은 순서)로 비교한다 */
const byCodeUnit = (a: string, b: string) => (a < b ? -1 : Number(a > b));

const summary = (values: Partial<StatsSummary> = {}): StatsSummary => ({
  from: '2026-11-01',
  to: '2026-11-09',
  statusCounts: {
    RECEIVED: 3,
    REVIEWING: 1,
    QUEUED: 2,
    PRINTING: 1,
    COMPLETED: 0,
    SHIPPED: 5,
    CANCELLED: 1,
    REJECTED: 0,
  },
  orderCount: 7,
  revenue: {
    orderKrw: 540000,
    remakeKrw: 12000,
    refundKrw: 27000,
    netKrw: 525000,
  },
  ...values,
});

describe('상태 칸', () => {
  it('API가 주는 상태 8개를 모두, 진행 순서대로 보인다', () => {
    expect(DASHBOARD_STATUSES).toEqual([
      'RECEIVED',
      'REVIEWING',
      'QUEUED',
      'PRINTING',
      'COMPLETED',
      'SHIPPED',
      'CANCELLED',
      'REJECTED',
    ]);
    expect([...DASHBOARD_STATUSES].sort(byCodeUnit)).toEqual(
      Object.keys(summary().statusCounts).sort(byCodeUnit),
    );
  });

  it('누르면 그 상태의 주문을 납기와 상관없이 목록에서 본다', () => {
    expect(ordersOfStatusHref('PRINTING')).toBe(
      '/backoffice/ops/orders?status=PRINTING&due=ALL',
    );
  });
});

describe('빈 기간 · 빈 현황', () => {
  it('접수도 매출도 없으면 조용한 기간이다', () => {
    expect(isQuietPeriod(summary())).toBe(false);
    expect(
      isQuietPeriod(
        summary({
          orderCount: 0,
          revenue: { orderKrw: 0, remakeKrw: 0, refundKrw: 0, netKrw: 0 },
        }),
      ),
    ).toBe(true);
    // 접수는 없어도 이전 주문의 환불 · 재제작 입금이 이 기간에 있을 수 있다
    expect(
      isQuietPeriod(
        summary({
          orderCount: 0,
          revenue: {
            orderKrw: 0,
            remakeKrw: 0,
            refundKrw: 5000,
            netKrw: -5000,
          },
        }),
      ),
    ).toBe(false);
  });

  it('상태별 수가 모두 0이면 주문이 없다', () => {
    expect(hasNoOrders(summary())).toBe(false);
    expect(
      hasNoOrders(
        summary({
          statusCounts: {
            RECEIVED: 0,
            REVIEWING: 0,
            QUEUED: 0,
            PRINTING: 0,
            COMPLETED: 0,
            SHIPPED: 0,
            CANCELLED: 0,
            REJECTED: 0,
          },
        }),
      ),
    ).toBe(true);
  });
});
