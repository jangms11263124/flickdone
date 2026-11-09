// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
  it('검색 화면을 불러오지 못하면 안내와 다시 불러오기를 두고, 다시 누르면 다시 그린다', async () => {
    postcode.load
      .mockRejectedValueOnce(new Error('blocked'))
      .mockResolvedValueOnce(undefined);
    render(
      <AddressSearchDialog open onOpenChange={() => {}} onPick={() => {}} />,
    );

    expect(screen.getByRole('status').textContent).toBe(
      '주소 찾기를 불러오는 중이에요',
    );
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /주소 찾기를 불러오지 못했어요/,
    );
    expect(postcode.embed).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));

    await vi.waitFor(() => expect(postcode.embed).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).toBeNull();
    // 다크 화면 색을 넘긴다(토큰 변수를 읽지 못하면 카카오 기본색)
    expect(postcode.embed.mock.calls[0][1]).toMatchObject({
      autoMappingRoad: true,
    });
  });
});
