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
  it('이름 · 연락처 · 주소 · 배송 요청을 한 줄씩 둔다 (QA 후속 2026-11-13)', () => {
    render(
      <OrderShippingCard shipping={{ ...shipping, note: '문 앞에 두세요' }} />,
    );

    const lines = [...card().querySelectorAll('p')].map((p) => p.textContent);
    expect(lines).toEqual([
      '김오리',
      '연락처 010-1234-5678',
      '(06236) 서울 강남구 테헤란로 212 12층',
      '배송 요청 문 앞에 두세요',
    ]);
  });

  it('연락처가 비면 그 줄을 뺀다', () => {
    render(<OrderShippingCard shipping={{ ...shipping, phone: ' ' }} />);

    const lines = [...card().querySelectorAll('p')].map((p) => p.textContent);
    expect(lines).toEqual(['김오리', '(06236) 서울 강남구 테헤란로 212 12층']);
  });

  it('받는 분이 비면 연락처 줄부터 둔다', () => {
    render(<OrderShippingCard shipping={{ ...shipping, recipientName: '' }} />);

    const line = card().querySelector('p');
    expect(line?.textContent).toBe('연락처 010-1234-5678');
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
