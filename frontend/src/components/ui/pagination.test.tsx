// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Pagination, pageCount, pageWindow } from './pagination';

afterEach(cleanup);

const hrefFor = (page: number) => `/orders?page=${page}`;
const attr = (element: HTMLElement, name: string) => element.getAttribute(name);

describe('pageCount · pageWindow', () => {
  it('전체 페이지 수. 비어도 1', () => {
    expect(pageCount(0, 20)).toBe(1);
    expect(pageCount(20, 20)).toBe(1);
    expect(pageCount(21, 20)).toBe(2);
  });

  it('지금 페이지를 가운데에 두고, 양 끝에서는 안쪽으로 민다', () => {
    expect(pageWindow(1, 3)).toEqual([1, 2, 3]);
    expect(pageWindow(1, 10)).toEqual([1, 2, 3, 4, 5]);
    expect(pageWindow(5, 10)).toEqual([3, 4, 5, 6, 7]);
    expect(pageWindow(10, 10)).toEqual([6, 7, 8, 9, 10]);
  });

  it('없는 페이지(전체보다 큼)면 마지막 페이지들을 보인다', () => {
    expect(pageWindow(9, 3)).toEqual([1, 2, 3]);
  });
});

describe('Pagination', () => {
  it('한 페이지뿐이면 그리지 않는다', () => {
    const { container } = render(
      <Pagination page={1} size={20} total={20} hrefFor={hrefFor} />,
    );
    expect(container.innerHTML).toBe('');
  });

  it('번호 링크와 지금 페이지(aria-current), 이전 · 다음 페이지', () => {
    render(<Pagination page={2} size={20} total={45} hrefFor={hrefFor} />);
    const nav = screen.getByRole('navigation', { name: '페이지 이동' });

    expect(
      within(nav)
        .getAllByRole('link')
        .map((link) => link.getAttribute('href')),
    ).toEqual([
      '/orders?page=1',
      '/orders?page=1',
      '/orders?page=2',
      '/orders?page=3',
      '/orders?page=3',
    ]);
    expect(attr(screen.getByRole('link', { name: '2' }), 'aria-current')).toBe(
      'page',
    );
    expect(
      attr(screen.getByRole('link', { name: '1' }), 'aria-current'),
    ).toBeNull();
  });

  it('첫 · 마지막 페이지에서는 갈 곳이 없는 쪽을 누를 수 없게 둔다', () => {
    render(<Pagination page={1} size={20} total={45} hrefFor={hrefFor} />);
    const previous = screen.getByRole('link', { name: '이전 페이지' });
    expect(attr(previous, 'aria-disabled')).toBe('true');
    expect(attr(previous, 'href')).toBeNull();
    expect(
      attr(screen.getByRole('link', { name: '다음 페이지' }), 'href'),
    ).toBe('/orders?page=2');
  });

  it('없는 페이지에서 이전은 마지막 페이지로', () => {
    render(<Pagination page={9} size={20} total={45} hrefFor={hrefFor} />);
    expect(
      attr(screen.getByRole('link', { name: '이전 페이지' }), 'href'),
    ).toBe('/orders?page=3');
    expect(
      attr(screen.getByRole('link', { name: '다음 페이지' }), 'aria-disabled'),
    ).toBe('true');
  });
});
