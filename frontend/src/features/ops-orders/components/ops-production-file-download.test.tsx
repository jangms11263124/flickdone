// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
} from '@/lib/api/test-backend';
import { OpsProductionFileDownload } from './ops-production-file-download';

const { startDownload } = vi.hoisted(() => ({ startDownload: vi.fn() }));
vi.mock('@/lib/save-file', () => ({ startDownload }));

const ORDER_NO = 'ORD-261020-0003';
const ITEM_NO = 'ORD-261020-0003-01';
const FILE_ROUTE = `GET /api/v1/orders/${ORDER_NO}/items/${ITEM_NO}/production-file`;
const SIGNED_URL = 'https://storage.example.com/analyses/1/output.stl?X-Amz=1';

const signed = (overrides: Partial<{ url: string; expiresAt: string }> = {}) =>
  json(200, {
    url: SIGNED_URL,
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
    unit: 'MM',
    ...overrides,
  });

function renderButton(
  status:
    'QUEUED' | 'PRINTING' | 'COMPLETED' | 'SHIPPED' | 'CANCELLED' = 'PRINTING',
  onChanged = vi.fn(),
) {
  render(
    <OpsProductionFileDownload
      order={{ orderNo: ORDER_NO, status }}
      item={{ itemNo: ITEM_NO }}
      onChanged={onChanged}
    />,
  );
  return onChanged;
}

const fileButton = () =>
  screen.getByRole('button', {
    name: new RegExp(`${ITEM_NO} 출력용 파일 받기|받는 중`),
  });

beforeEach(() => setAccessToken('token'));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  startDownload.mockClear();
});

describe('OpsProductionFileDownload', () => {
  it.each(['QUEUED', 'PRINTING', 'COMPLETED'] as const)(
    '%s 주문은 품목의 전체 번호로 서명 URL을 받아 내려받기를 시작한다',
    async (status) => {
      const calls = fakeBackend({ [FILE_ROUTE]: () => signed() });
      renderButton(status);

      fireEvent.click(fileButton());

      await waitFor(() =>
        expect(startDownload).toHaveBeenCalledWith(SIGNED_URL),
      );
      expect(calls[0]?.headers.get('Authorization')).toBe('Bearer token');
      expect(countCalls(calls, FILE_ROUTE)).toBe(1);
      expect(screen.queryByRole('alert')).toBeNull();
    },
  );

  it('제작에 쓰는 mm 파일이고 화면 미리보기용과 다르다고 알린다', () => {
    renderButton();
    expect(
      screen.getByText(
        '제작에 쓰는 mm 단위 파일이에요. 화면 미리보기용 파일과 달라요.',
      ),
    ).toBeTruthy();
  });

  it.each(['SHIPPED', 'CANCELLED'] as const)(
    '%s 주문은 버튼 대신 받을 수 있는 상태만 안내하고 요청하지 않는다',
    (status) => {
      const calls = fakeBackend({ [FILE_ROUTE]: () => signed() });
      renderButton(status);

      expect(screen.queryByRole('button')).toBeNull();
      expect(
        screen.getByText(
          '출력용 파일은 제작 대기 · 제작 중 · 제작 완료 주문에서만 받을 수 있어요.',
        ),
      ).toBeTruthy();
      expect(countCalls(calls, FILE_ROUTE)).toBe(0);
    },
  );

  it('받는 동안은 버튼을 끄고 받는 중을 보이며, 여러 번 눌러도 한 번만 받는다', async () => {
    let finish: (response: Response) => void = () => {};
    const calls = fakeBackend({
      [FILE_ROUTE]: () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    });
    renderButton();

    fireEvent.click(fileButton());
    fireEvent.click(fileButton());
    await waitFor(() =>
      expect(fileButton().getAttribute('aria-busy')).toBe('true'),
    );
    expect(fileButton()).toHaveProperty('disabled', true);
    expect(fileButton().textContent).toBe('받는 중');
    expect(countCalls(calls, FILE_ROUTE)).toBe(1);

    finish(signed());
    await waitFor(() =>
      expect(fileButton().getAttribute('aria-busy')).toBeNull(),
    );
    expect(startDownload).toHaveBeenCalledTimes(1);
  });

  it('누를 때마다 서명 URL을 새로 받는다(5분 안에 다시 눌러도 이전 주소를 쓰지 않는다)', async () => {
    let call = 0;
    const calls = fakeBackend({
      [FILE_ROUTE]: () => {
        call += 1;
        return signed({ url: `${SIGNED_URL}&n=${call}` });
      },
    });
    renderButton();

    fireEvent.click(fileButton());
    await waitFor(() => expect(startDownload).toHaveBeenCalledTimes(1));
    fireEvent.click(fileButton());
    await waitFor(() => expect(startDownload).toHaveBeenCalledTimes(2));

    expect(countCalls(calls, FILE_ROUTE)).toBe(2);
    expect(startDownload.mock.calls.map(([url]) => url)).toEqual([
      `${SIGNED_URL}&n=1`,
      `${SIGNED_URL}&n=2`,
    ]);
  });

  it('받은 서명 URL이 이미 만료돼 있으면 한 번 다시 받아 새 주소로 시작한다', async () => {
    let call = 0;
    const calls = fakeBackend({
      [FILE_ROUTE]: () => {
        call += 1;
        return call === 1
          ? signed({
              url: 'https://storage.example.com/old',
              expiresAt: new Date(Date.now() - 1_000).toISOString(),
            })
          : signed();
      },
    });
    renderButton();
    fireEvent.click(fileButton());

    await waitFor(() => expect(startDownload).toHaveBeenCalledTimes(1));
    expect(startDownload).toHaveBeenCalledWith(SIGNED_URL);
    expect(countCalls(calls, FILE_ROUTE)).toBe(2);
  });

  it('제작 단계가 아니라는 409면 알리고 주문을 다시 받게 한다', async () => {
    fakeBackend({
      [FILE_ROUTE]: () =>
        apiError(409, 'ORDER_NOT_IN_PRODUCTION', { orderStatus: 'CANCELLED' }),
    });
    const onChanged = renderButton();
    fireEvent.click(fileButton());

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('받을 수 없는 주문 상태예요');
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(startDownload).not.toHaveBeenCalled();
  });

  it.each([
    [409, 'UNIT_CONVERSION_REQUIRED', '원본으로 대신 받을 수 없어요'],
    [410, 'FILE_DELETED', '원본 파일이 삭제돼'],
    [503, 'STORAGE_UNAVAILABLE', '파일 저장소에 연결할 수 없어요'],
    [403, 'FORBIDDEN', '권한이 없어요'],
  ])(
    '%i %s면 까닭만 알리고 저장하지 않으며 주문은 다시 받지 않는다',
    async (status, code, message) => {
      fakeBackend({ [FILE_ROUTE]: () => apiError(status, code) });
      const onChanged = renderButton();
      fireEvent.click(fileButton());

      expect((await screen.findByRole('alert')).textContent).toContain(message);
      expect(onChanged).not.toHaveBeenCalled();
      expect(startDownload).not.toHaveBeenCalled();
      // 같은 일을 하는 버튼을 또 두지 않는다
      expect(screen.getAllByRole('button')).toHaveLength(1);
    },
  );

  it('연결이 끊기면 위 버튼을 다시 누르게 안내하고, 다시 누르면 안내를 지우고 받는다', async () => {
    let fail = true;
    fakeBackend({
      [FILE_ROUTE]: () => {
        if (fail) throw new TypeError('fetch failed');
        return signed();
      },
    });
    renderButton();
    fireEvent.click(fileButton());

    expect((await screen.findByRole('alert')).textContent).toContain(
      '출력용 파일을 받지 못했어요',
    );

    fail = false;
    fireEvent.click(fileButton());
    await waitFor(() => expect(startDownload).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
