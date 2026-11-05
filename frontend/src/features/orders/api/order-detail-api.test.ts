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

  it('권한 오류를 그대로 던진다', async () => {
    fakeBackend({
      'GET /api/v1/orders/ORD-1/payments': () => apiError(403, 'FORBIDDEN'),
    });

    await expect(fetchOrderPayments('ORD-1')).rejects.toMatchObject({
      status: 403,
    });
  });
});
