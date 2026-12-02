import { describe, expect, it } from 'vitest';
import {
  opsFilterError,
  opsOrderDetailHref,
  opsOrderQuery,
  opsOrderReturnHref,
  opsOrdersHref,
  parseOpsOrderFilters,
  REFUND_PENDING_HREF,
} from './ops-order-query';

const parse = (search = '') =>
  parseOpsOrderFilters(new URLSearchParams(search));

describe('운영자 주문 조회 조건', () => {
  it('기본 업무는 상태를 생략하고 오늘·이후 납기를 사용한다', () => {
    expect(opsOrderQuery(parse())).toMatchObject({
      status: undefined,
      due: 'UPCOMING',
      page: 1,
      size: 20,
    });
    expect(opsOrdersHref(parse())).toBe('/backoffice/ops/orders');
    expect(
      parse('status=unknown&due=unknown&paymentStatus=unknown&page=-1'),
    ).toEqual(parse());
  });

  it('전체 상태 해제와 납기 해제는 독립적이며 환불 바로가기는 둘 다 해제한다', () => {
    expect(opsOrderQuery(parse('status=ALL')).due).toBe('UPCOMING');
    expect(
      opsOrderQuery(parse(REFUND_PENDING_HREF.split('?')[1])),
    ).toMatchObject({
      status: 'ALL',
      due: 'ALL',
      paymentStatus: 'REFUND_REQUESTED',
    });
  });

  it('검색어를 정규화하고 +·%·_ 문자를 URL에서 왕복 보존한다', () => {
    const filters = { ...parse(), email: ' Ap+_%! ', q: ' ORD_% ', page: 2 };
    const query = opsOrderQuery(filters);
    expect(query.email).toBe('ap+_%!');
    expect(query.q).toBe('ORD_%');
    expect(parse(opsOrdersHref(filters).split('?')[1])).toMatchObject({
      email: 'ap+_%!',
      q: 'ORD_%',
      page: 2,
    });
  });

  it.each([
    ['email=ap+ple', '이메일'],
    [`email=${'a'.repeat(256)}`, '이메일'],
    [`q=${'a'.repeat(129)}`, '128자'],
    ['from=2026-02-30', '날짜'],
    ['from=0000-01-01', '날짜'],
    ['from=2026-11-03&to=2026-11-02', '기간 종료'],
  ])('잘못된 입력을 차단한다: %s', (query, message) => {
    expect(opsFilterError(parse(query))).toContain(message);
  });

  it('정상 날짜와 한쪽 기간·빈 이메일은 허용한다', () => {
    expect(opsFilterError(parse('from=2024-02-29&email=+++'))).toBeUndefined();
    expect(opsOrderQuery(parse('email=+++')).email).toBeUndefined();
  });

  it('상세 주소와 복귀 주소에 필터·페이지를 유지하고 외부 복귀를 차단한다', () => {
    const filters = parse('status=ALL&due=ALL&email=ap&page=3');
    const href = opsOrderDetailHref('ORD-261022-0003', filters);
    const returnTo = new URL(href, 'https://orders.invalid').searchParams.get(
      'returnTo',
    );
    expect(opsOrderReturnHref(returnTo)).toBe(opsOrdersHref(filters));
    for (const value of [
      'https://evil.invalid/ops/orders',
      '//evil.invalid/ops/orders',
      '/backoffice/ops/orders/other',
      'https://[',
      'javascript:alert(1)',
      String.raw`\evil.invalid\ops\orders`,
    ]) {
      expect(opsOrderReturnHref(value)).toBe('/backoffice/ops/orders');
    }
  });
});
