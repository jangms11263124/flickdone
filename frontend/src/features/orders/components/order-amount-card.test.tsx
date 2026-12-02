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
    requestedDueDate: '2099-11-20',
    remakeCharge: { ...orderDetail().remakeCharge, dueDate: '2026-11-14' },
  });

  it('고객 화면은 공급가를 부가세 전 금액, 날짜를 요일까지 쓴다', () => {
    render(
      <OrderAmountCard
        order={{ ...order, paymentStatus: 'UNPAID' }}
        audience="customer"
      />,
    );

    expect(amountText()).toContain('부가세 전 금액');
    expect(amountText()).not.toContain('공급가');
    expect(amountText()).toContain('희망 납기11월 20일 (금)');
  });

  it('고객 화면의 납기는 희망 납기와, 결제한 진행 중이면 예상 발송일 (S15P31D110-348)', () => {
    const { unmount } = render(
      <OrderAmountCard
        order={{ ...order, paymentStatus: 'UNPAID' }}
        audience="customer"
      />,
    );
    expect(amountText()).not.toContain('제작 기간');
    expect(amountText()).not.toContain('재제작 예상 납기');
    unmount();

    const paid = render(
      <OrderAmountCard
        order={order}
        audience="customer"
        expectedDueDate="2026-11-13"
        today="2026-11-11"
      />,
    );
    expect(amountText()).toContain('희망 납기11월 20일 (금)');
    expect(amountText()).toContain('예상 발송11월 13일 (금)');
    paid.unmount();

    // 지난 예상 발송일은 보이지 않는다(제목 아래 한 줄이 늦어짐을 알린다)
    render(
      <OrderAmountCard
        order={order}
        audience="customer"
        expectedDueDate="2026-11-10"
        today="2026-11-11"
      />,
    );
    expect(amountText()).not.toContain('예상 발송');
  });

  it('고객 화면은 청구 금액을 맨 위에 크게 두고, 구성은 견적서와 같은 금액 구성 접기 안에 둔다 (S15P31D110-333)', () => {
    const { unmount } = render(
      <OrderAmountCard
        order={{ ...order, paymentStatus: 'UNPAID' }}
        audience="customer"
      />,
    );
    expect(
      screen
        .getByRole('region', { name: '주문 금액' })
        .querySelector('dl .text-price'),
    ).not.toBeNull();
    unmount();

    render(<OrderAmountCard order={order} audience="customer" />);
    const card = screen.getByRole('region', { name: '주문 금액' });
    const top = card.querySelector('dl')!;
    expect(top.textContent).toBe('청구 금액부가세 포함1,821,160원');
    // 낼 돈은 파랑으로 칠한다 (QA 101)
    expect(top.querySelector('.text-price.text-primary')).not.toBeNull();
    const details = card.querySelector('details')!;
    expect(details.open).toBe(false);
    expect(details.querySelector('summary')?.textContent).toBe('금액 구성');
    // 07은 품목 금액 합계 줄 없이 부가세 전 금액 · 부가세만 (QA 후속 2026-11-13)
    expect(details.textContent).toBe(
      '금액 구성부가세 전 금액1,655,600원부가세 (10%)165,560원',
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
