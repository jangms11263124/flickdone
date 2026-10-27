import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { attrsOf } from '@/components/ui/test-markup';
import {
  DfmBadge,
  DfmCheckBadge,
  OrderStatusBadge,
  PaymentStatusBadge,
  QuoteStatusBadge,
} from './status-badge';

describe('상태 배지', () => {
  it('상태값을 data-status에 남기고 문구·톤으로 보인다', () => {
    const html = renderToStaticMarkup(<QuoteStatusBadge status="QUOTED" />);
    const attr = attrsOf(html, 'span');

    expect(attr('data-status')).toBe('QUOTED');
    expect(attr('data-tone')).toBe('info');
    expect(html).toContain('견적 도착');
  });

  it('검토·대기 상태는 시계 아이콘', () => {
    const html = renderToStaticMarkup(<OrderStatusBadge status="REVIEWING" />);

    expect(attrsOf(html, 'span')('data-tone')).toBe('warning');
    expect(attrsOf(html, 'svg')('class')).toContain('lucide-clock');
  });

  it('완료 상태는 체크 아이콘(success 기본)', () => {
    const html = renderToStaticMarkup(<PaymentStatusBadge status="PAID" />);

    expect(attrsOf(html, 'svg')('class')).toContain('lucide-check');
    expect(html).toContain('결제 완료');
  });

  it('className 등 나머지 속성을 넘긴다', () => {
    const html = renderToStaticMarkup(
      <OrderStatusBadge status="PRINTING" className="ml-2" />,
    );

    expect(attrsOf(html, 'span')('class')).toContain('ml-2');
  });
});

describe('DFM 배지', () => {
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
    expect(html).toContain('검사 전');
  });
});
