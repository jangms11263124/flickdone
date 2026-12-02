import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { attrsOf } from '@/components/ui/test-markup';
import {
  DfmBadge,
  DfmCheckBadge,
  OrderProgressStatus,
  OrderStatusBadge,
  PaymentStatusBadge,
  QuoteStatusBadge,
} from './status-badge';

describe('상태 배지', () => {
  it('상태값을 data-status에 남기고 문구·톤으로 보인다', () => {
    const html = renderToStaticMarkup(<QuoteStatusBadge status="QUOTED" />);
    const attr = attrsOf(html, 'span');

    expect(attr('data-status')).toBe('QUOTED');
    expect(attr('data-tone')).toBe('plain');
    expect(html).toContain('주문 가능');
  });

  it('고객 화면은 아이콘 없이 글자만, 할 일 · 문제만 색 (docs/screens.md 5장 27번)', () => {
    const reviewing = renderToStaticMarkup(
      <OrderStatusBadge status="REVIEWING" />,
    );
    const unpaid = renderToStaticMarkup(
      <PaymentStatusBadge status="UNPAID" orderStatus="RECEIVED" />,
    );
    const rejected = renderToStaticMarkup(
      <OrderStatusBadge status="REJECTED" />,
    );

    expect(attrsOf(reviewing, 'span')('data-tone')).toBe('plain');
    expect(reviewing).toContain('확인 중');
    expect(attrsOf(unpaid, 'span')('data-tone')).toBe('warning');
    expect(attrsOf(rejected, 'span')('data-tone')).toBe('danger');
    for (const html of [reviewing, unpaid, rejected]) {
      expect(html).not.toContain('<svg');
    }
  });

  it('고객 화면 상태는 바탕 없이 글자로만, 할 일 · 문제만 색 글자 (S15P31D110-351)', () => {
    const quoted = renderToStaticMarkup(<QuoteStatusBadge status="QUOTED" />);
    const expired = renderToStaticMarkup(<QuoteStatusBadge status="EXPIRED" />);
    const rejected = renderToStaticMarkup(
      <OrderStatusBadge status="REJECTED" />,
    );
    const unpaid = renderToStaticMarkup(
      <OrderProgressStatus status="RECEIVED" paymentStatus="UNPAID" />,
    );

    // 진행 중은 진한 글자, 끝남은 흐린 글자. 톤(뜻)은 그대로 남는다
    expect(attrsOf(quoted, 'span')('data-tone')).toBe('plain');
    expect(attrsOf(quoted, 'span')('class')).toContain('text-foreground');
    expect(attrsOf(expired, 'span')('data-tone')).toBe('muted');
    expect(attrsOf(expired, 'span')('class')).toContain(
      'text-muted-foreground',
    );
    for (const html of [quoted, expired, rejected, unpaid]) {
      const cls = attrsOf(html, 'span')('class') ?? '';
      expect(cls).toContain('bg-transparent');
      expect(cls).toContain('px-0');
      expect(cls).not.toMatch(
        /bg-(secondary|info-bg|success-bg|warning-bg|danger-bg)/,
      );
    }
    expect(attrsOf(rejected, 'span')('class')).toContain('text-danger');
    expect(attrsOf(unpaid, 'span')('class')).toContain('text-warning');
  });

  it('운영자 화면 배지는 바탕 있는 색 배지 그대로', () => {
    const html = renderToStaticMarkup(
      <OrderStatusBadge status="PRINTING" audience="operator" />,
    );
    expect(attrsOf(html, 'span')('data-tone')).toBe('info');
    expect(attrsOf(html, 'span')('class')).toContain('bg-info-bg');
  });

  it('운영자 화면의 검토 · 대기는 시계, 완료는 체크 아이콘', () => {
    const reviewing = renderToStaticMarkup(
      <OrderStatusBadge status="REVIEWING" audience="operator" />,
    );
    const paid = renderToStaticMarkup(
      <PaymentStatusBadge status="PAID" audience="operator" />,
    );

    expect(attrsOf(reviewing, 'span')('data-tone')).toBe('warning');
    expect(attrsOf(reviewing, 'svg')('class')).toContain('lucide-clock');
    expect(attrsOf(paid, 'svg')('class')).toContain('lucide-check');
  });

  it('icon={null}이면 아이콘 없이 글자만 (고객 견적 화면)', () => {
    const quote = renderToStaticMarkup(
      <QuoteStatusBadge status="ACCEPTED" icon={null} />,
    );
    const dfm = renderToStaticMarkup(<DfmBadge verdict="PASS" icon={null} />);
    const check = renderToStaticMarkup(
      <DfmCheckBadge verdict="PASS" icon={null} />,
    );

    for (const html of [quote, dfm, check]) {
      expect(html).not.toContain('<svg');
    }
    expect(quote).toContain('주문 완료');
    expect(dfm).toContain('제작 가능');
    expect(check).toContain('통과');
  });

  it('className 등 나머지 속성을 넘긴다', () => {
    const html = renderToStaticMarkup(
      <OrderStatusBadge status="PRINTING" className="ml-2" />,
    );

    expect(attrsOf(html, 'span')('class')).toContain('ml-2');
  });
});

describe('DFM 배지', () => {
  it('검사 목록 표시를 요청해도 운영자 배지는 기존 코드·톤을 유지한다', () => {
    const html = renderToStaticMarkup(
      <DfmCheckBadge
        verdict="PASS"
        audience="operator"
        appearance="checklist"
      />,
    );
    expect(html).toContain('PASS');
    expect(attrsOf(html, 'span')('data-tone')).toBe('success');
  });

  it('고객 화면 기본은 한글', () => {
    const html = renderToStaticMarkup(
      <DfmBadge verdict="WARN" warnCount={3} />,
    );

    expect(html).toContain('경고 3');
    expect(attrsOf(html, 'span')('data-status')).toBe('WARN');
  });

  it('운영자 화면은 영어 판정 코드', () => {
    expect(
      renderToStaticMarkup(<DfmBadge verdict="FAIL" audience="operator" />),
    ).toContain('FAIL');
    expect(
      renderToStaticMarkup(
        <DfmCheckBadge verdict="PASS" audience="operator" />,
      ),
    ).toContain('PASS');
  });

  it('판정이 없으면 data-status를 붙이지 않는다', () => {
    const html = renderToStaticMarkup(<DfmBadge verdict={null} />);

    expect(attrsOf(html, 'span')('data-status')).toBeUndefined();
    expect(html).toContain('운영자 확인');
  });
});

describe('운영자 화면 · 결제 맥락', () => {
  it('audience="operator"면 상태 코드 그대로', () => {
    expect(
      renderToStaticMarkup(
        <QuoteStatusBadge status="IN_REVIEW" audience="operator" />,
      ),
    ).toContain('IN_REVIEW');
    expect(
      renderToStaticMarkup(
        <OrderStatusBadge status="SHIPPED" audience="operator" />,
      ),
    ).toContain('SHIPPED');
  });

  it('취소된 주문의 UNPAID는 결제할 차례가 아니라 흐린 결제 없음', () => {
    const html = renderToStaticMarkup(
      <PaymentStatusBadge status="UNPAID" orderStatus="CANCELLED" />,
    );

    expect(html).toContain('결제 없음');
    expect(attrsOf(html, 'span')('data-tone')).toBe('muted');
    expect(html).not.toContain('<svg');
  });

  it('재제작 추가 청구가 남으면 추가 결제 대기 (고객 노랑 · 운영자 시계)', () => {
    const customer = renderToStaticMarkup(
      <PaymentStatusBadge status="PAID" remakePending />,
    );
    const operator = renderToStaticMarkup(
      <PaymentStatusBadge status="PAID" remakePending audience="operator" />,
    );

    expect(customer).toContain('추가 결제 대기');
    expect(attrsOf(customer, 'span')('data-status')).toBe('PAID');
    expect(attrsOf(customer, 'span')('data-tone')).toBe('warning');
    expect(customer).not.toContain('<svg');
    expect(attrsOf(operator, 'svg')('class')).toContain('lucide-clock');
  });
});
