// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AddressSearchDialog } from './address-search-dialog';

const postcode = vi.hoisted(() => ({
  load: vi.fn<() => Promise<void>>(),
  embed: vi.fn(),
}));
vi.mock('@/lib/kakao-postcode', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/kakao-postcode')>()),
  loadKakaoPostcode: postcode.load,
  embedKakaoPostcode: postcode.embed,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('AddressSearchDialog', () => {
  it('검색 화면을 불러오지 못하면 직접 입력하기 · 다시 불러오기를 두고, 다시 누르면 다시 그린다', async () => {
    postcode.load
      .mockRejectedValueOnce(new Error('blocked'))
      .mockResolvedValueOnce(undefined);
    render(
      <AddressSearchDialog
        open
        onOpenChange={() => {}}
        onPick={() => {}}
        onManual={() => {}}
      />,
    );

    expect(screen.getByRole('status').textContent).toBe(
      '주소 찾기를 불러오는 중이에요',
    );
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /주소 찾기를 불러오지 못했어요/,
    );
    expect(postcode.embed).not.toHaveBeenCalled();
    // 불러오지 못하면 아래 글자 링크 대신 주 버튼 하나만 둔다
    expect(
      screen.getAllByRole('button', { name: '직접 입력하기' }),
    ).toHaveLength(1);

    const retry = screen.getByRole('button', { name: '다시 불러오기' });
    retry.focus();
    fireEvent.click(retry);

    await vi.waitFor(() => expect(postcode.embed).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).toBeNull();
    // 누른 버튼이 사라져도 포커스는 대화상자 안 '직접 입력하기'에 남는다
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: '직접 입력하기' }),
    );
    // 다크 화면 색을 넘긴다(토큰 변수를 읽지 못하면 카카오 기본색)
    expect(postcode.embed.mock.calls[0][1]).toMatchObject({
      autoMappingRoad: true,
    });
  });

  it('다시 불러와도 못 불러오면 포커스를 다시 나타난 다시 불러오기에 둔다', async () => {
    postcode.load.mockRejectedValue(new Error('blocked'));
    render(
      <AddressSearchDialog
        open
        onOpenChange={() => {}}
        onPick={() => {}}
        onManual={() => {}}
      />,
    );
    const first = await screen.findByRole('button', { name: '다시 불러오기' });
    first.focus();
    fireEvent.click(first);

    await vi.waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: '다시 불러오기' }),
      ),
    );
    postcode.load.mockReset();
  });

  it.each([
    ['불러온 뒤 검색 화면 아래 글자 링크', () => Promise.resolve()],
    ['불러오지 못했을 때 주 버튼', () => Promise.reject(new Error('blocked'))],
  ])(
    '%s로 직접 입력을 고르면 닫으며 알리고, 우편번호 칸으로 포커스를 옮긴다',
    async (_, load) => {
      postcode.load.mockImplementationOnce(load);
      const onManual = vi.fn();
      const focusAfterManual = vi.fn();
      function Harness() {
        const [open, setOpen] = useState(true);
        return (
          <AddressSearchDialog
            open={open}
            onOpenChange={setOpen}
            onPick={() => {}}
            onManual={onManual}
            focusAfterManual={focusAfterManual}
          />
        );
      }
      render(<Harness />);
      await vi.waitFor(() => expect(screen.queryByRole('status')).toBeNull());

      fireEvent.click(screen.getByRole('button', { name: '직접 입력하기' }));

      expect(onManual).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      // 닫힌 뒤 포커스는 다음 틱에 옮긴다(Radix FocusScope)
      await vi.waitFor(() => expect(focusAfterManual).toHaveBeenCalledTimes(1));
    },
  );
});
