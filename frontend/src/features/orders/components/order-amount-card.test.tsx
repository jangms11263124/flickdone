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

  it('고객 화면은 청구 금액을 맨 위에 크게 두고, 구성은 견적서와 같은 금액 구성 접기 안에 둔다 (S15P31D110-333)', () => {
    render(<OrderAmountCard order={order} audience="customer" />);

    const card = screen.getByRole('region', { name: '주문 금액' });
    const top = card.querySelector('dl')!;
    expect(top.textContent).toBe('청구 금액부가세 포함1,821,160원');
    expect(top.querySelector('.text-price')).not.toBeNull();
    const details = card.querySelector('details')!;
    expect(details.open).toBe(false);
    expect(details.querySelector('summary')?.textContent).toBe('금액 구성');
    expect(details.textContent).toContain(
      '품목 금액 합계 (2품목)1,655,621원' +
        '부가세 전 금액품목 금액 합계를 100원 단위로 반올림1,655,600원' +
        '부가세 (10%)165,560원',
    );
  });

  it('운영자 화면(10 주문 관리)은 이름 · 날짜 꼴이 그대로다', () => {
    render(<OrderAmountCard order={order} />);

    expect(amountText()).toContain('공급가 (부가세 별도)');
    expect(amountText()).toContain('희망 납기11월 20일');
    expect(amountText()).not.toContain('(금)');
    expect(amountText()).toContain('재제작 예상 납기11월 14일');
  });

  it('운영자 화면은 금액 줄이 그대로다(접기 없이 공급가 · 부가세 · 청구 금액, S15P31D110-333)', () => {
    render(<OrderAmountCard order={order} />);

    const card = screen.getByRole('region', { name: '주문 금액' });
    expect(card.querySelector('details')).toBeNull();
    expect(card.querySelector('dl')?.textContent).toBe(
      '공급가 (부가세 별도)1,655,600원부가세 (10%)165,560원청구 금액1,821,160원',
    );
    expect(amountText()).not.toContain('품목 금액 합계');
  });
});
