// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { QuoteEstimate } from '../api/quotes-api';
import type { TotalEstimateView } from '../utils/live-estimate';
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

const LINES = [
  { itemNo: 1, name: 'bracket.stl', lineTotal: 202_675 },
  { itemNo: 2, name: 'housing.obj', lineTotal: 263_025 },
];

afterEach(cleanup);

describe('ItemEstimate', () => {
  it('고른 파일의 예상 금액과 수량 · 부가세 별도를 보인다', () => {
    const { container } = render(
      <ItemEstimate
        view={{ kind: 'price', price: PRICE, quantity: 5, updating: false }}
      />,
    );
    expect(container.textContent).toBe(
      '이 파일 예상 금액202,675원계산 기준5개 · 부가세 별도',
    );
    expect(container.querySelector('dl')?.getAttribute('aria-busy')).toBe(
      'false',
    );
  });

  it('수량 할인이 붙으면 05 단가 내역과 같은 할인율을 보인다', () => {
    render(
      <ItemEstimate
        view={{
          kind: 'price',
          // 40,000원 × 10개 × 0.975 + 2,675원
          price: { ...PRICE, quantityDiscountRate: 0.975, lineTotal: 392_675 },
          quantity: 10,
          updating: false,
        }}
      />,
    );
    expect(screen.getByText('10개 · 2.5% 할인 · 부가세 별도')).toBeTruthy();
  });

  it('할인율로 금액이 맞지 않으면(운영자가 정한 금액) 할인을 적지 않는다', () => {
    render(
      <ItemEstimate
        view={{
          kind: 'price',
          price: { ...PRICE, quantityDiscountRate: 0.95 },
          quantity: 5,
          updating: false,
        }}
      />,
    );
    expect(screen.getByText('5개 · 부가세 별도')).toBeTruthy();
  });

  it('다시 계산하는 동안은 앞 금액과 아래 줄을 그대로 두고 다시 계산하는 중이라고 알린다', () => {
    const { container } = render(
      <ItemEstimate
        view={{ kind: 'price', price: PRICE, quantity: 5, updating: true }}
      />,
    );
    expect(screen.getByText('202,675원')).toBeTruthy();
    expect(screen.getByText('다시 계산하는 중')).toBeTruthy();
    expect(screen.getByText('5개 · 부가세 별도')).toBeTruthy();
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
  const total = (
    summary: Partial<QuoteEstimate['summary']> = {},
  ): Extract<TotalEstimateView, { kind: 'total' }> => ({
    kind: 'total',
    summary: { ...SUMMARY, ...summary },
    undecided: 0,
    lines: LINES,
    updating: false,
  });

  function renderTotal(
    view: TotalEstimateView,
    props: Partial<{
      requestedDueDate: string | null;
      open: boolean;
      onOpenChange: (open: boolean) => void;
      onRetry: () => void;
    }> = {},
  ) {
    return render(
      <EstimateTotal
        view={view}
        onRetry={props.onRetry ?? vi.fn()}
        requestedDueDate={props.requestedDueDate ?? null}
        open={props.open ?? false}
        onOpenChange={props.onOpenChange ?? vi.fn()}
      />,
    );
  }

  it('예상 금액 합계(부가세 포함)와 예상 납기를 월 · 일로 보인다', () => {
    renderTotal(total());
    expect(screen.getByText('예상 금액 합계')).toBeTruthy();
    expect(screen.getByText('512,270원')).toBeTruthy();
    expect(
      screen.getByText('부가세 포함 · 예상 납기 11월 6일 (금)'),
    ).toBeTruthy();
  });

  it('금액 미정 품목이 있으면 지금까지 더한 금액이라고 알리고 납기는 보이지 않는다', () => {
    renderTotal({ ...total({ partial: true }), undecided: 1 });
    expect(screen.getByText('지금까지 예상 금액')).toBeTruthy();
    expect(
      screen.getByText('부가세 포함 · 파일 1개는 나중에 더해요'),
    ).toBeTruthy();
    expect(screen.queryByText(/예상 납기/)).toBeNull();
  });

  it('최소 주문 금액에 못 미치면 남은 금액을 알리고, 늦기까지 하면 그 아래에 함께 알린다', () => {
    const { container } = renderTotal(
      total({ minimumOrderMet: false, shortfallKrw: 4300 }),
      { requestedDueDate: '2026-11-05' },
    );
    expect(container.textContent).toContain(
      '최소 주문까지 4,300원 남았어요희망 수령일보다 늦어요',
    );
  });

  it('예상 납기가 희망 수령일보다 늦으면 알린다', () => {
    renderTotal(total(), { requestedDueDate: '2026-11-05' });
    expect(screen.getByText('희망 수령일보다 늦어요')).toBeTruthy();
    cleanup();
    renderTotal(total(), { requestedDueDate: '2026-11-06' });
    expect(screen.queryByText('희망 수령일보다 늦어요')).toBeNull();
  });

  it('다시 계산하는 동안은 앞 합계와 안내 줄을 그대로 두어 높이가 바뀌지 않는다', () => {
    renderTotal({
      ...total({ minimumOrderMet: false, shortfallKrw: 4300 }),
      updating: true,
    });
    expect(screen.getByText('512,270원')).toBeTruthy();
    expect(screen.getByText('다시 계산하는 중')).toBeTruthy();
    expect(
      screen.getByText('부가세 포함 · 예상 납기 11월 6일 (금)'),
    ).toBeTruthy();
    expect(screen.getByText('최소 주문까지 4,300원 남았어요')).toBeTruthy();
  });

  it('자세히를 누르면 열고, 열려 있으면 Esc나 바깥을 누를 때 닫는다', () => {
    const onOpenChange = vi.fn();
    renderTotal(total(), { onOpenChange });
    const button = screen.getByRole('button', { name: '금액 자세히' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    // 닫혀 있으면 가리킬 창이 없다
    expect(button.getAttribute('aria-controls')).toBeNull();
    fireEvent.click(button);
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    // 닫혀 있으면 Esc · 바깥 누르기는 아무것도 하지 않는다
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.pointerDown(document.body);
    expect(onOpenChange).toHaveBeenCalledOnce();

    cleanup();
    onOpenChange.mockClear();
    renderTotal(total(), { onOpenChange, open: true });
    // 창 안을 누르면 그대로 둔다
    fireEvent.pointerDown(screen.getByText('bracket.stl'));
    expect(onOpenChange).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    fireEvent.pointerDown(document.body);
    expect(onOpenChange).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: '금액 접기' }));
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it('금액 자세히는 파일별 금액 → 부가세 전 금액 → 최소 주문 금액 → 부가세 → 합계를 보인다', () => {
    renderTotal(total({ minimumOrderMet: false, shortfallKrw: 4300 }), {
      open: true,
    });
    const button = screen.getByRole('button', { name: '금액 접기' });
    expect(button.getAttribute('aria-expanded')).toBe('true');
    const detail = document.getElementById(
      button.getAttribute('aria-controls') ?? '',
    );
    // 가운데를 줄인 파일 이름은 화면 읽기용 전체 이름과 보이는 글자가 함께 있다. 읽히는 글자만 본다
    const spoken = detail?.cloneNode(true) as HTMLElement | undefined;
    spoken
      ?.querySelectorAll('[aria-hidden="true"]')
      .forEach((hidden) => hidden.remove());
    expect(spoken?.textContent).toBe(
      'bracket.stl202,675원housing.obj263,025원' +
        '부가세 전 금액100원 단위 반올림465,700원' +
        '최소 주문 금액 (부가세 별도)470,000원' +
        '부가세 (10%)46,570원합계512,270원',
    );
  });

  it('금액 자세히에서 금액을 정하지 못한 파일은 미정, 합계는 부분 합계', () => {
    renderTotal(
      {
        ...total({ partial: true }),
        undecided: 1,
        lines: [LINES[0], { itemNo: 2, name: 'housing.obj', lineTotal: null }],
      },
      { open: true },
    );
    expect(screen.getByText('미정')).toBeTruthy();
    expect(screen.getByText('부분 합계')).toBeTruthy();
  });

  it('계산하지 못했으면 다시 계산하기를 누를 수 있다', () => {
    const onRetry = vi.fn();
    renderTotal({ kind: 'failed' }, { onRetry });
    expect(screen.getByText('금액을 계산하지 못했어요')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '다시 계산하기' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('파일이 준비되지 않았으면 아무것도 보이지 않는다', () => {
    const { container } = renderTotal(null);
    expect(container.textContent).toBe('');
  });
});
