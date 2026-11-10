// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AuthError from '../(auth)/error';
import CustomerError from './error';

afterEach(cleanup);

describe.each([
  ['고객 화면', CustomerError],
  ['인증 화면', AuthError],
])('%s 오류 화면', (_, ErrorPage) => {
  it('한국어로 알리고 내부 오류 내용은 숨기며, 다시 시도 · 홈으로를 둔다', () => {
    const retry = vi.fn();
    render(<ErrorPage error={new Error('ABS_LIKE 내부 정보')} retry={retry} />);

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('화면을 불러오지 못했어요');
    expect(alert.textContent).not.toContain('내부 정보');
    expect(
      screen.getByRole('link', { name: '홈으로' }).getAttribute('href'),
    ).toBe('/');
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(retry).toHaveBeenCalledOnce();
  });
});
