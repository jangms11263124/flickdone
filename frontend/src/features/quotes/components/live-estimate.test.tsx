// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { QuoteEstimate } from '../api/quotes-api';
import { EstimateTotal, ItemEstimate } from './live-estimate';

const PRICE = {
  unitPrice: 40_000,
  quantityDiscountRate: 1,
  lineFixedCost: 2675,
  lineTotal: 202_675,
};

const SUMMARY: QuoteEstimate['summary'] = {
  itemsTotal: 465_700,
  total: 465_700,
  vat: 46_570,
  totalWithVat: 512_270,
  minimumOrderMet: true,
  shortfallKrw: 0,
  leadTimeBusinessDays: 4,
  expectedDueDate: '2026-11-06',
  partial: false,
};

afterEach(cleanup);

describe('ItemEstimate', () => {
  it('고른 파일의 예상 금액과 몇 개 기준인지 보인다', () => {
    const { container } = render(
      <ItemEstimate
        view={{ kind: 'price', price: PRICE, quantity: 5, updating: false }}
      />,
    );
    expect(container.textContent).toBe(
      '이 파일 예상 금액202,675원수량5개 기준',
    );
    expect(container.querySelector('dl')?.getAttribute('aria-busy')).toBe(
      'false',
    );
  });

  it('다시 계산하는 동안은 앞 금액을 두고 다시 계산하는 중이라고 알린다', () => {
    const { container } = render(
      <ItemEstimate
        view={{ kind: 'price', price: PRICE, quantity: 5, updating: true }}
      />,
    );
    expect(screen.getByText('202,675원')).toBeTruthy();
    expect(screen.getByText('다시 계산하는 중')).toBeTruthy();
    expect(container.querySelector('dl')?.getAttribute('aria-busy')).toBe(
      'true',
    );
  });

  it('금액을 정하지 못한 품목은 0원 대신 운영자가 알려 준다고 보인다', () => {
    render(<ItemEstimate view={{ kind: 'undecided' }} />);
    expect(screen.getByText('운영자가 확인하고 알려드려요')).toBeTruthy();
    expect(screen.queryByText(/0원/)).toBeNull();
  });

  it('계산할 수 없으면 까닭만 보인다', () => {
    render(<ItemEstimate view={{ kind: 'text', text: '분석 중' }} />);
    expect(screen.getByText('분석 중')).toBeTruthy();
  });
});

describe('EstimateTotal', () => {
  const total = (summary: Partial<QuoteEstimate['summary']> = {}) => ({
    kind: 'total' as const,
    summary: { ...SUMMARY, ...summary },
    undecided: 0,
    updating: false,
  });

  it('예상 금액 합계(부가세 포함)와 예상 납기를 보인다', () => {
    const { container } = render(
      <EstimateTotal view={total()} onRetry={vi.fn()} />,
    );
    expect(container.textContent).toBe(
      '예상 금액 합계512,270원부가세 포함 · 예상 납기 11-06',
    );
  });

  it('금액 미정 품목이 있으면 빼고 더한 합계라고 알리고 납기는 보이지 않는다', () => {
    const { container } = render(
      <EstimateTotal
        view={{ ...total({ partial: true }), undecided: 1 }}
        onRetry={vi.fn()}
      />,
    );
    expect(container.textContent).toBe(
      '예상 금액 · 미정 1개 빼고512,270원부가세 포함',
    );
  });

  it('최소 주문 금액에 못 미치면 모자란 공급가를 알린다', () => {
    render(
      <EstimateTotal
        view={total({ minimumOrderMet: false, shortfallKrw: 4300 })}
        onRetry={vi.fn()}
      />,
    );
    expect(
      screen.getByText('주문하려면 공급가 4,300원이 더 필요해요'),
    ).toBeTruthy();
  });

  it('다시 계산하는 동안은 앞 합계를 두고 다시 계산하는 중이라고 알린다', () => {
    render(
      <EstimateTotal view={{ ...total(), updating: true }} onRetry={vi.fn()} />,
    );
    expect(screen.getByText('512,270원')).toBeTruthy();
    expect(screen.getByText('다시 계산하는 중')).toBeTruthy();
  });

  it('계산하지 못했으면 다시 계산하기를 누를 수 있다', () => {
    const onRetry = vi.fn();
    render(<EstimateTotal view={{ kind: 'failed' }} onRetry={onRetry} />);
    expect(screen.getByText('금액을 계산하지 못했어요')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '다시 계산하기' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('파일이 준비되지 않았으면 아무것도 보이지 않는다', () => {
    const { container } = render(
      <EstimateTotal view={null} onRetry={vi.fn()} />,
    );
    expect(container.textContent).toBe('');
  });
});
