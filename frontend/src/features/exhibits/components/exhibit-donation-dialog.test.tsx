// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { expectNoAxeViolations } from '@/lib/test-axe';
import { ExhibitDonationDialog } from './exhibit-donation-dialog';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('기부 배송지 입력 시안', () => {
  it('배송지를 입력하고 닫아도 전송·저장하지 않고 다시 열면 입력을 비운다', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    localStorage.clear();
    sessionStorage.clear();
    render(<ExhibitDonationDialog />);

    fireEvent.click(screen.getByRole('button', { name: '기부하기' }));
    expect(
      screen.getByRole('dialog', { name: '기부 배송지 입력' }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByLabelText('받는 분')),
    );
    fireEvent.change(screen.getByLabelText('받는 분'), {
      target: { value: '확인용 이름' },
    });
    fireEvent.change(screen.getByLabelText('주소'), {
      target: { value: '화면 확인용 주소' },
    });
    fireEvent.click(screen.getByRole('button', { name: '입력 완료' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(fetch).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: '기부하기' }));
    expect(screen.getByLabelText('받는 분')).toHaveProperty('value', '');
    expect(screen.getByLabelText('주소')).toHaveProperty('value', '');
  });

  it.each(['museum', 'museum-contrast'])(
    '포털로 열린 창도 작품 화면의 %s 테마를 유지하고 취소하면 버튼으로 돌아온다',
    async (theme) => {
      render(
        <div data-theme={theme}>
          <ExhibitDonationDialog />
        </div>,
      );
      const opener = screen.getByRole('button', { name: '기부하기' });
      opener.focus();
      fireEvent.click(opener);
      expect(screen.getByRole('dialog').getAttribute('data-theme')).toBe(theme);
      fireEvent.click(screen.getByRole('button', { name: '취소' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(document.activeElement).toBe(opener);
    },
  );

  it('입력 이름과 대화상자 접근성을 지킨다', async () => {
    render(<ExhibitDonationDialog />);
    fireEvent.click(screen.getByRole('button', { name: '기부하기' }));
    await expectNoAxeViolations(screen.getByRole('dialog'));
  });
});
