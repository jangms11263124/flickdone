import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import { apiError, fakeBackend, json } from '@/lib/api/test-backend';
import { orderDetail, orderPayment } from '../utils/test-order';
import {
  fetchOrderDetail,
  fetchOrderPayments,
  PAYMENT_PAGE_SIZE,
} from './order-detail-api';

beforeEach(() => setAccessToken('test-token'));
afterEach(() => vi.unstubAllGlobals());

describe('주문 상세 조회', () => {
  it('주문번호를 주소에 안전하게 넣고 응답을 그대로 돌려준다', async () => {
    const order = orderDetail({ orderNo: 'A/B' });
    const calls = fakeBackend({
      'GET /api/v1/orders/A%2FB': () => json(200, order),
    });

    expect(await fetchOrderDetail('A/B')).toEqual(order);
    expect(calls[0].path).toBe('/api/v1/orders/A%2FB');
    expect(calls[0].headers.get('Authorization')).toBe('Bearer test-token');
  });

  it('금액이 없는 응답(MES 모양)은 이 화면에서 쓰지 않는다', async () => {
    const { items } = orderDetail();
    fakeBackend({
      'GET /api/v1/orders/ORD-1': () =>
        json(200, { orderNo: 'ORD-1', status: 'QUEUED', items }),
    });

    await expect(fetchOrderDetail('ORD-1')).rejects.toThrow('금액이 없는');
  });

  it('없는 주문은 404 오류를 던진다', async () => {
    fakeBackend({
      'GET /api/v1/orders/ORD-9': () => apiError(404, 'NOT_FOUND'),
    });

    await expect(fetchOrderDetail('ORD-9')).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });
  });
});

describe('결제 · 환불 내역 조회', () => {
  it('size 최대값으로 한 번 받아 items를 돌려준다', async () => {
    const payments = [orderPayment(), orderPayment({ kind: 'REFUND' })];
    const calls = fakeBackend({
      'GET /api/v1/orders/ORD-1/payments': () =>
        json(200, { items: payments, page: 1, size: 100, total: 2 }),
    });

    expect(await fetchOrderPayments('ORD-1')).toEqual(payments);
    expect(calls).toHaveLength(1);
    expect(calls[0].path).toBe(
      `/api/v1/orders/ORD-1/payments?page=1&size=${PAYMENT_PAGE_SIZE}`,
    );
  });

  it('101건이면 두 번째 쪽까지 받아 뒤쪽 환불 기록이 빠지지 않는다', async () => {
    // 최신순이라 환불은 가장 오래된 101번째에 있다
    const rows = Array.from({ length: 101 }, (_, index) =>
      index === 100
        ? orderPayment({ kind: 'REFUND', createdAt: '2026-10-01T00:00:00Z' })
        : orderPayment({
            createdAt: `2026-10-${String(30 - (index % 29)).padStart(2, '0')}T00:00:00Z`,
          }),
    );
    const calls = fakeBackend({
      'GET /api/v1/orders/ORD-1/payments': (call) => {
        const page = Number(
          new URL(call.path, 'https://x').searchParams.get('page'),
        );
        const items = rows.slice((page - 1) * 100, page * 100);
        return json(200, { items, page, size: 100, total: 101 });
      },
    });

    const payments = await fetchOrderPayments('ORD-1');

    expect(payments).toHaveLength(101);
    expect(payments[100].kind).toBe('REFUND');
    expect(calls.map((call) => call.path)).toEqual([
      '/api/v1/orders/ORD-1/payments?page=1&size=100',
      '/api/v1/orders/ORD-1/payments?page=2&size=100',
    ]);
  });

  it('total이 실제보다 커도 빈 쪽이 오면 멈춘다', async () => {
    const calls = fakeBackend({
      'GET /api/v1/orders/ORD-1/payments': (call) => {
        const page = Number(
          new URL(call.path, 'https://x').searchParams.get('page'),
        );
        return json(200, {
          items: page === 1 ? [orderPayment()] : [],
          page,
          size: 100,
          total: 500,
        });
      },
    });

    expect(await fetchOrderPayments('ORD-1')).toHaveLength(1);
    expect(calls).toHaveLength(2);
  });

  it('중간 쪽이 실패하면 받은 일부를 내놓지 않고 오류를 던진다', async () => {
    fakeBackend({
      'GET /api/v1/orders/ORD-1/payments': (call) => {
        const page = Number(
          new URL(call.path, 'https://x').searchParams.get('page'),
        );
        return page === 1
          ? json(200, {
              items: new Array(100).fill(orderPayment()),
              page,
              size: 100,
              total: 150,
            })
          : apiError(500, 'INTERNAL_ERROR');
      },
    });

    await expect(fetchOrderPayments('ORD-1')).rejects.toMatchObject({
      status: 500,
    });
  });

  it('권한 오류를 그대로 던진다', async () => {
    fakeBackend({
      'GET /api/v1/orders/ORD-1/payments': () => apiError(403, 'FORBIDDEN'),
    });

    await expect(fetchOrderPayments('ORD-1')).rejects.toMatchObject({
      status: 403,
    });
  });
});
