// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MAIN_CONTENT_ID } from './main-content-id';
import { SkipLink } from './skip-link';

afterEach(cleanup);

describe('SkipLink', () => {
  it('누르면 주소를 바꾸지 않고 본문(main)에 포커스를 준다', () => {
    render(
      <>
        <SkipLink />
        <main id={MAIN_CONTENT_ID}>본문</main>
      </>,
    );
    const link = screen.getByRole('link', { name: '본문으로 바로가기' });
    expect(link.getAttribute('href')).toBe(`#${MAIN_CONTENT_ID}`);

    const notPrevented = fireEvent.click(link);

    expect(notPrevented).toBe(false);
    const main = screen.getByRole('main');
    expect(document.activeElement).toBe(main);
    // 본문은 바로가기로 포커스를 받는 동안만 tabindex를 갖는다(빈 곳을 눌러도 포커스를 받지 않게)
    expect(main.getAttribute('tabindex')).toBe('-1');
    main.blur();
    expect(main.hasAttribute('tabindex')).toBe(false);
  });

  it('본문이 없으면 막지 않고 브라우저 기본 동작(#main-content)에 맡긴다', () => {
    render(<SkipLink />);

    expect(
      fireEvent.click(screen.getByRole('link', { name: '본문으로 바로가기' })),
    ).toBe(true);
  });
});
