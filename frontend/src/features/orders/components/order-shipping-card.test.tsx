// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { OrderShippingCard } from './order-shipping-card';

afterEach(cleanup);

const shipping = {
  recipientName: '김오리',
  phone: '01012345678',
  postalCode: '06236',
  address1: '서울 강남구 테헤란로 212',
  address2: '12층',
  note: null,
};

const card = () => screen.getByRole('region', { name: '받는 곳' });

describe('OrderShippingCard', () => {
  it('받는 분 · 연락처 사이 구분자는 보이기만 하고, 화면 읽기에는 연락처라고 읽힌다', () => {
    render(<OrderShippingCard shipping={shipping} />);

    const line = card().querySelector('p');
    expect(line?.textContent).toBe('김오리 · , 연락처 010-1234-5678');
    expect(line?.querySelector('[aria-hidden="true"]')?.textContent).toBe(
      ' · ',
    );
    expect(card().textContent).toContain(
      '(06236) 서울 강남구 테헤란로 212 12층',
    );
  });

  it('연락처가 비면 구분자 · 연락처 이름표를 함께 뺀다', () => {
    render(<OrderShippingCard shipping={{ ...shipping, phone: ' ' }} />);

    const line = card().querySelector('p');
    expect(line?.textContent).toBe('김오리');
  });

  it('받는 분이 비면 연락처만 이름표와 함께 둔다', () => {
    render(<OrderShippingCard shipping={{ ...shipping, recipientName: '' }} />);

    const line = card().querySelector('p');
    expect(line?.textContent).toBe('연락처 010-1234-5678');
    expect(line?.querySelector('[aria-hidden="true"]')).toBeNull();
  });

  it('우편번호 · 상세 주소가 비면 빈 괄호 · 띄어쓰기를 남기지 않는다', () => {
    render(
      <OrderShippingCard
        shipping={{ ...shipping, postalCode: '', address2: null }}
      />,
    );

    expect(card().textContent).toContain('서울 강남구 테헤란로 212');
    expect(card().textContent).not.toContain('()');
  });
});
