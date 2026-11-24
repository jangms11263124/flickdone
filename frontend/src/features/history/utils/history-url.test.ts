import { describe, expect, it } from 'vitest';
import {
  hasFilters,
  historyHref,
  isDateText,
  orderDetailPath,
  orderFiltersFromForm,
  parseOrderFilters,
  parsePage,
  parseQuoteFilters,
} from './history-url';

const params = (search: string) => new URLSearchParams(search);

describe('parsePage', () => {
  it.each([
    ['', 1],
    ['page=3', 3],
    ['page=0', 1],
    ['page=-2', 1],
    ['page=1.5', 1],
    ['page=abc', 1],
    ['page=9999999', 1],
  ])('%s → %d', (search, page) => {
    expect(parsePage(params(search))).toBe(page);
  });
});

describe('isDateText', () => {
  it('YYYY-MM-DD이고 달력에 있는 날짜만', () => {
    expect(isDateText('2026-10-30')).toBe(true);
    expect(isDateText('2028-02-29')).toBe(true);
    expect(isDateText('2026-02-29')).toBe(false);
    expect(isDateText('2026-13-01')).toBe(false);
    expect(isDateText('2026-1-1')).toBe(false);
    expect(isDateText('20261030')).toBe(false);
  });
});

describe('parseOrderFilters', () => {
  it('상태 · 기간 · 검색어를 읽고, 값이 없는 조건은 넣지 않는다', () => {
    expect(
      parseOrderFilters(
        params('status=PRINTING&from=2026-10-01&to=2026-10-22&q=+0003+'),
      ),
    ).toEqual({
      status: 'PRINTING',
      from: '2026-10-01',
      to: '2026-10-22',
      q: '0003',
    });
    expect(parseOrderFilters(params('q=%20%20&status='))).toEqual({});
  });

  it('모르는 상태 · 날짜가 아닌 값은 버린다 (ALL은 고객 화면에서 쓰지 않는다)', () => {
    expect(
      parseOrderFilters(params('status=ALL&from=2026-02-30&to=어제')),
    ).toEqual({});
    expect(parseOrderFilters(params('status=constructor'))).toEqual({});
  });

  it('시작일이 종료일보다 늦으면 기간을 뺀다. 같은 날은 그대로', () => {
    expect(
      parseOrderFilters(params('from=2026-10-22&to=2026-10-01&q=1')),
    ).toEqual({ q: '1' });
    expect(parseOrderFilters(params('from=2026-10-22&to=2026-10-22'))).toEqual({
      from: '2026-10-22',
      to: '2026-10-22',
    });
  });

  it('결제 대기는 paymentStatus=UNPAID. 상태 칸이 하나라 주문 상태와 함께 오면 주문 상태만', () => {
    expect(parseOrderFilters(params('paymentStatus=UNPAID'))).toEqual({
      paymentStatus: 'UNPAID',
    });
    expect(
      parseOrderFilters(params('status=RECEIVED&paymentStatus=UNPAID')),
    ).toEqual({ status: 'RECEIVED' });
    expect(parseOrderFilters(params('paymentStatus=PAID'))).toEqual({});
  });

  it('검색어는 128자까지만', () => {
    const q = parseOrderFilters(params(`q=${'a'.repeat(200)}`)).q;
    expect(q).toHaveLength(128);
  });
});

describe('orderFiltersFromForm', () => {
  it('상태 칸의 결제 대기는 paymentStatus로, 나머지는 status로 보낸다', () => {
    const form = { from: '2026-10-01', to: '', q: '' };
    expect(orderFiltersFromForm({ ...form, status: 'UNPAID' })).toEqual({
      paymentStatus: 'UNPAID',
      from: '2026-10-01',
    });
    expect(orderFiltersFromForm({ ...form, status: 'SHIPPED' })).toEqual({
      status: 'SHIPPED',
      from: '2026-10-01',
    });
    expect(orderFiltersFromForm({ ...form, status: '' })).toEqual({
      from: '2026-10-01',
    });
  });
});

describe('parseQuoteFilters', () => {
  it('견적 상태 하나만 읽는다', () => {
    expect(parseQuoteFilters(params('status=DRAFT&q=1'))).toEqual({
      status: 'DRAFT',
    });
    expect(parseQuoteFilters(params('status=PRINTING'))).toEqual({});
  });
});

describe('historyHref', () => {
  it('값이 있는 조건과 2쪽부터의 page만 붙인다', () => {
    expect(historyHref('/orders', {})).toBe('/orders');
    expect(historyHref('/orders', {}, 1)).toBe('/orders');
    expect(historyHref('/quotes', { status: 'QUOTED' }, 2)).toBe(
      '/quotes?status=QUOTED&page=2',
    );
    expect(
      historyHref('/orders', { from: '2026-10-01', q: 'ORD 1&2' }, 3),
    ).toBe('/orders?from=2026-10-01&q=ORD+1%262&page=3');
  });

  it('주소로 만든 조건을 다시 읽으면 같다', () => {
    const filters = { status: 'SHIPPED', to: '2026-10-22', q: '0003' } as const;
    const url = new URL(historyHref('/orders', filters, 4), 'https://x');
    expect(parseOrderFilters(url.searchParams)).toEqual(filters);
    expect(parsePage(url.searchParams)).toBe(4);
  });
});

describe('hasFilters · orderDetailPath', () => {
  it('조건이 하나라도 있는지', () => {
    expect(hasFilters({})).toBe(false);
    expect(hasFilters({ q: '1' })).toBe(true);
  });

  it('주문 상세 주소는 번호를 인코딩한다', () => {
    expect(orderDetailPath('ORD-261020-0003')).toBe('/orders/ORD-261020-0003');
    expect(orderDetailPath('A/B')).toBe('/orders/A%2FB');
  });
});
