// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { orderDetail } from '../utils/test-order';
import { OrderAmountCard } from './order-amount-card';

vi.mock('./order-pdf-download', () => ({ OrderPdfDownload: () => null }));

afterEach(cleanup);

const amountText = () =>
  screen.getByRole('region', { name: '주문 금액' }).textContent ?? '';

describe('주문 금액 카드 (S15P31D110-326)', () => {
  const order = orderDetail({
    requestedDueDate: '2026-11-20',
    remakeCharge: { ...orderDetail().remakeCharge, dueDate: '2026-11-14' },
  });

  it('고객 화면은 공급가를 부가세 전 금액, 날짜를 요일까지 쓴다', () => {
    render(<OrderAmountCard order={order} audience="customer" />);

    expect(amountText()).toContain('부가세 전 금액');
    expect(amountText()).not.toContain('공급가');
    expect(amountText()).toContain('희망 납기11월 20일 (금)');
    expect(amountText()).toContain('재제작 예상 납기11월 14일 (토)');
  });

  it('운영자 화면(10 주문 관리)은 이름 · 날짜 꼴이 그대로다', () => {
    render(<OrderAmountCard order={order} />);

    expect(amountText()).toContain('공급가 (부가세 별도)');
    expect(amountText()).toContain('희망 납기11월 20일');
    expect(amountText()).not.toContain('(금)');
    expect(amountText()).toContain('재제작 예상 납기11월 14일');
  });
});
