// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useCurrentNavSection, useHeaderNavSection } from './nav-section-store';

function renderHeader(pathname: string) {
  return renderHook((path: string) => useCurrentNavSection(path), {
    initialProps: pathname,
  });
}

describe('useCurrentNavSection', () => {
  it('견적서는 화면이 정한 메뉴를 따르고, 정하기 전에는 직전 강조를 둔다', () => {
    // 처음 연 견적서는 정해질 때까지 강조하지 않는다
    const header = renderHeader('/quotes/Q-1');
    expect(header.result.current).toBeNull();

    const reviewPage = renderHook(() => useHeaderNavSection('history'));
    header.rerender('/quotes/Q-1');
    expect(header.result.current).toBe('history');

    // 화면을 떠나도 다음 화면이 정하기 전까지는 그대로
    reviewPage.unmount();
    header.rerender('/quotes/Q-1');
    expect(header.result.current).toBe('history');

    // 내 견적(/quotes)에서 다른 견적서를 열면 불러오는 동안 내 주문 · 견적을 두고, 정해지면 바꾼다
    header.rerender('/quotes');
    expect(header.result.current).toBe('history');
    header.rerender('/quotes/Q-2');
    expect(header.result.current).toBe('history');
    const quotedPage = renderHook(() => useHeaderNavSection('quote'));
    header.rerender('/quotes/Q-2');
    expect(header.result.current).toBe('quote');
    quotedPage.unmount();
  });

  it('주소로 정해지는 화면은 화면이 정한 메뉴를 쓰지 않는다', () => {
    const page = renderHook(() => useHeaderNavSection('history'));
    expect(renderHeader('/quote/new').result.current).toBe('quote');
    expect(renderHeader('/quotes/Q-1/edit').result.current).toBe('quote');
    expect(renderHeader('/login').result.current).toBeNull();
    page.unmount();
  });
});
