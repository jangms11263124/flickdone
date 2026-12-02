// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
} from '@/lib/api/test-backend';
import { useRecentQuotes } from './use-recent-quotes';

const item = (quoteNo: string, status = 'QUOTED') => ({
  quoteNo,
  status,
  revisionNo: 1,
  itemsCount: 1,
  totalWithVat: 1000,
  currency: 'KRW',
  // 아주 먼 날이라 테스트 시각과 관계없이 남은 날이 있다
  expiresAt: '2099-11-03T05:30:00Z',
  createdAt: '2026-10-20T05:30:00Z',
});

beforeEach(() => setAccessToken('token'));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('useRecentQuotes', () => {
  it('로그인한 고객이 아니면 부르지 않고 빈 목록(처음 온 고객)', () => {
    const calls = fakeBackend({});
    const { result } = renderHook(() => useRecentQuotes(null));

    expect(result.current?.quotes).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('최근 100개 중 이어 할 견적(작성 중 · 검토 중 · 견적 도착)을 모두, 받기 전에는 null(아직 모름)', async () => {
    const calls = fakeBackend({
      'GET /api/v1/quotes': () =>
        json(200, {
          items: [
            item('Q-ACCEPTED', 'ACCEPTED'),
            item('Q-QUOTED'),
            item('Q-REJECTED', 'REJECTED'),
            // 서버가 아직 QUOTED로 주어도 기한이 지났으면 만료라 뺀다
            { ...item('Q-OLD'), expiresAt: '2020-01-01T00:00:00Z' },
            item('Q-DRAFT', 'DRAFT'),
            item('Q-EXPIRED', 'EXPIRED'),
            item('Q-REVIEW', 'IN_REVIEW'),
            item('Q-DRAFT-2', 'DRAFT'),
          ],
          page: 1,
          size: 20,
          total: 8,
        }),
    });
    const { result } = renderHook(() => useRecentQuotes('usr_1'));

    expect(result.current).toBeNull();
    await waitFor(() =>
      expect(result.current?.quotes.map((q) => q.quoteNo)).toEqual([
        'Q-QUOTED',
        'Q-DRAFT',
        'Q-REVIEW',
        'Q-DRAFT-2',
      ]),
    );
    // 이어 할 견적은 모두 옆으로 밀어 보인다 (S15P31D110-380)
    expect(calls[0].path).toBe('/api/v1/quotes?size=100');
    expect(result.current?.loadedAt).toBeGreaterThan(0);
  });

  it('이어 할 견적이 없으면 빈 목록(처음 온 고객 안내)', async () => {
    fakeBackend({
      'GET /api/v1/quotes': () =>
        json(200, {
          items: [item('Q-1', 'ACCEPTED'), item('Q-2', 'EXPIRED')],
          page: 1,
          size: 20,
          total: 2,
        }),
    });
    const { result } = renderHook(() => useRecentQuotes('usr_1'));

    await waitFor(() => expect(result.current?.quotes).toEqual([]));
  });

  it('불러오지 못하면 빈 목록으로 두어 처음 온 고객 안내를 보인다', async () => {
    fakeBackend({
      'GET /api/v1/quotes': () => apiError(500, 'INTERNAL_ERROR'),
    });
    const { result } = renderHook(() => useRecentQuotes('usr_1'));

    await waitFor(() => expect(result.current?.quotes).toEqual([]));
  });

  it('계정이 바뀌면 앞 계정의 견적을 보이지 않고 다시 부른다', async () => {
    const calls = fakeBackend({
      'GET /api/v1/quotes': () =>
        json(200, { items: [item('Q-1')], page: 1, size: 3, total: 1 }),
    });
    const { result, rerender } = renderHook(
      ({ owner }) => useRecentQuotes(owner),
      { initialProps: { owner: 'usr_1' } },
    );
    await waitFor(() => expect(result.current?.quotes).toHaveLength(1));

    rerender({ owner: 'usr_2' });
    expect(result.current).toBeNull();
    await waitFor(() => expect(result.current?.quotes).toHaveLength(1));
    expect(countCalls(calls, 'GET /api/v1/quotes')).toBe(2);
  });

  it('로그아웃했다가 같은 계정으로 다시 로그인하면 새로 받을 때까지 앞 목록을 보이지 않는다', async () => {
    fakeBackend({
      'GET /api/v1/quotes': () =>
        json(200, { items: [item('Q-1')], page: 1, size: 3, total: 1 }),
    });
    const { result, rerender } = renderHook(
      ({ owner }: { owner: string | null }) => useRecentQuotes(owner),
      { initialProps: { owner: 'usr_1' as string | null } },
    );
    await waitFor(() => expect(result.current?.quotes).toHaveLength(1));

    rerender({ owner: null });
    expect(result.current?.quotes).toEqual([]);
    rerender({ owner: 'usr_1' });
    expect(result.current).toBeNull();
    await waitFor(() => expect(result.current?.quotes).toHaveLength(1));
  });
});

describe('useRecentQuotes 다시 불러오기 (S15P31D110-300)', () => {
  it('견적을 버린 뒤 다시 불러 목록을 맞춘다', async () => {
    let items = [
      item('Q-DRAFT', 'DRAFT'),
      item('Q-2'),
      item('Q-3'),
      item('Q-4'),
    ];
    const calls = fakeBackend({
      'GET /api/v1/quotes': () =>
        json(200, { items, page: 1, size: 20, total: items.length }),
    });
    const { result } = renderHook(() => useRecentQuotes('usr_1'));
    await waitFor(() =>
      expect(result.current?.quotes.map((q) => q.quoteNo)).toEqual([
        'Q-DRAFT',
        'Q-2',
        'Q-3',
        'Q-4',
      ]),
    );

    items = items.slice(1);
    await act(() => result.current?.refresh?.('Q-DRAFT'));

    expect(result.current?.quotes.map((q) => q.quoteNo)).toEqual([
      'Q-2',
      'Q-3',
      'Q-4',
    ]);
    expect(countCalls(calls, 'GET /api/v1/quotes')).toBe(2);
  });

  it('다시 부르지 못하면 처음 온 고객처럼 비우지 않고 버린 견적만 뺀다', async () => {
    let fail = false;
    fakeBackend({
      'GET /api/v1/quotes': () =>
        fail
          ? apiError(500, 'INTERNAL_ERROR')
          : json(200, {
              items: [item('Q-DRAFT', 'DRAFT'), item('Q-2')],
              page: 1,
              size: 20,
              total: 2,
            }),
    });
    const { result } = renderHook(() => useRecentQuotes('usr_1'));
    await waitFor(() => expect(result.current?.quotes).toHaveLength(2));

    fail = true;
    await act(() => result.current?.refresh?.('Q-DRAFT'));

    expect(result.current?.quotes.map((q) => q.quoteNo)).toEqual(['Q-2']);
  });
});
