import { describe, expect, it } from 'vitest';
import {
  BACKOFFICE_NAV,
  backofficeNavCurrent,
  backofficeNavFor,
} from './backoffice-nav';

const labels = (groups: ReturnType<typeof backofficeNavFor>) =>
  groups.flatMap((group) => group.items.map((item) => item.label));

const [work, admin] = BACKOFFICE_NAV;
const [reviews, orders] = work.items;
const [masters, reviewRules] = admin.items;

describe('backofficeNavFor', () => {
  it('운영자는 업무·정책 조회 메뉴를 보고 사용자 관리는 보지 못한다', () => {
    const groups = backofficeNavFor('OPERATOR');
    expect(groups.map((group) => group.label)).toEqual(['업무', '관리']);
    expect(labels(groups)).toEqual([
      '견적 검토',
      '주문 관리',
      '주문 현황',
      '작품 음성 안내',
      '재질 · 후공정 · 단가',
      '검토 조건',
    ]);
  });

  it('관리자는 업무와 관리 메뉴를 모두 본다', () => {
    const groups = backofficeNavFor('ADMIN');
    expect(groups.map((group) => group.label)).toEqual(['업무', '관리']);
    expect(labels(groups)).toEqual([
      '견적 검토',
      '주문 관리',
      '주문 현황',
      '작품 음성 안내',
      '재질 · 후공정 · 단가',
      '검토 조건',
      '사용자 · 역할',
    ]);
  });

  it('로그인 상태를 되살리기 전·비회원은 메뉴가 없다', () => {
    expect(backofficeNavFor(null)).toEqual([]);
    expect(backofficeNavFor(undefined)).toEqual([]);
  });

  it('고객이면 메뉴가 없다', () => {
    expect(backofficeNavFor('CUSTOMER')).toEqual([]);
  });
});

describe('backofficeNavCurrent', () => {
  it('메뉴 주소 그 화면이면 page', () => {
    expect(backofficeNavCurrent(reviews, '/backoffice/ops/reviews')).toBe(
      'page',
    );
    expect(backofficeNavCurrent(masters, '/backoffice/admin/masters')).toBe(
      'page',
    );
  });

  it('메뉴에 속한 다른 화면이면 true', () => {
    expect(
      backofficeNavCurrent(orders, '/backoffice/ops/orders/ORD-261020-0003'),
    ).toBe('true');
    // 단가 정책은 재질 · 후공정 · 단가 메뉴에 속한다
    expect(
      backofficeNavCurrent(masters, '/backoffice/admin/pricing-policies'),
    ).toBe('true');
  });

  it('다른 메뉴의 화면이나 앞부분만 같은 주소는 붙이지 않는다', () => {
    expect(
      backofficeNavCurrent(reviews, '/backoffice/ops/orders'),
    ).toBeUndefined();
    expect(
      backofficeNavCurrent(reviews, '/backoffice/ops/reviewsx'),
    ).toBeUndefined();
    expect(
      backofficeNavCurrent(reviewRules, '/backoffice/admin/pricing-policies'),
    ).toBeUndefined();
  });
});
