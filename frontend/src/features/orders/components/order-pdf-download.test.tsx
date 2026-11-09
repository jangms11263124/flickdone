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
import { apiError, countCalls, fakeBackend } from '@/lib/api/test-backend';
import { OrderPdfDownload } from './order-pdf-download';

const { saveFile } = vi.hoisted(() => ({ saveFile: vi.fn() }));
vi.mock('@/lib/save-file', () => ({ saveFile }));

const ORDER_NO = 'ORD-261020-0003';
const PDF_ROUTE = `GET /api/v1/orders/${ORDER_NO}/pdf`;

function pdf(disposition?: string): Response {
  const headers = new Headers({ 'Content-Type': 'application/pdf' });
  if (disposition) headers.set('Content-Disposition', disposition);
  // jsdom의 Blob은 Node Response 본문으로 읽히지 않아 글자로 준다
  return new Response('%PDF-1.4', { status: 200, headers });
}

const pdfButton = () =>
  screen.getByRole('button', { name: /주문서 PDF 받기|받는 중/ });

beforeEach(() => setAccessToken('token'));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  saveFile.mockClear();
});

describe('OrderPdfDownload', () => {
  it('보조 버튼(테두리)이고, 누르면 주문서 PDF를 받아 응답 헤더의 이름으로 저장한다', async () => {
    const calls = fakeBackend({
      [PDF_ROUTE]: () => pdf(`attachment; filename="order-${ORDER_NO}.pdf"`),
    });
    render(<OrderPdfDownload orderNo={ORDER_NO} />);

    expect(pdfButton().dataset.variant).toBe('secondary');
    fireEvent.click(pdfButton());

    await waitFor(() => expect(saveFile).toHaveBeenCalledTimes(1));
    const [blob, name] = saveFile.mock.calls[0] as [Blob, string];
    expect(name).toBe(`order-${ORDER_NO}.pdf`);
    expect(await blob.text()).toBe('%PDF-1.4');
    expect(calls[0]?.headers.get('Authorization')).toBe('Bearer token');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('응답에 파일 이름이 없으면 같은 규칙(order-주문번호.pdf)으로 짓는다', async () => {
    fakeBackend({ [PDF_ROUTE]: () => pdf() });
    render(<OrderPdfDownload orderNo={ORDER_NO} />);
    fireEvent.click(pdfButton());
    await waitFor(() =>
      expect(saveFile).toHaveBeenCalledWith(
        expect.anything(),
        `order-${ORDER_NO}.pdf`,
      ),
    );
  });

  it('받는 동안은 버튼을 끄고 받는 중을 보이며, 여러 번 눌러도 한 번만 받는다', async () => {
    let finish: (response: Response) => void = () => {};
    const calls = fakeBackend({
      [PDF_ROUTE]: () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    });
    render(<OrderPdfDownload orderNo={ORDER_NO} />);

    fireEvent.click(pdfButton());
    fireEvent.click(pdfButton());
    await waitFor(() =>
      expect(pdfButton().getAttribute('aria-busy')).toBe('true'),
    );
    expect(pdfButton()).toHaveProperty('disabled', true);
    expect(pdfButton().textContent).toBe('받는 중');
    expect(countCalls(calls, PDF_ROUTE)).toBe(1);

    finish(pdf(`attachment; filename="order-${ORDER_NO}.pdf"`));
    await waitFor(() =>
      expect(pdfButton().getAttribute('aria-busy')).toBeNull(),
    );
    expect(pdfButton()).toHaveProperty('disabled', false);
    expect(saveFile).toHaveBeenCalledTimes(1);
  });

  it.each([
    [401, 'LOGIN_REQUIRED', '로그인이 끝났어요'],
    [403, 'FORBIDDEN', '이 주문서를 받을 권한이 없어요.'],
    [404, 'NOT_FOUND', '주문서를 찾을 수 없어요.'],
  ])(
    '%i이면 까닭을 알리고 저장하지 않으며, 다시 하라는 버튼은 두지 않는다',
    async (status, code, message) => {
      fakeBackend({
        [PDF_ROUTE]: () => apiError(status, code),
        // 401은 토큰을 한 번 갱신해 보고 실패한다
        'POST /api/v1/auth/refresh': () => apiError(401, 'UNAUTHORIZED'),
      });
      render(<OrderPdfDownload orderNo={ORDER_NO} />);
      fireEvent.click(pdfButton());

      expect((await screen.findByRole('alert')).textContent).toContain(message);
      expect(screen.getAllByRole('button')).toHaveLength(1);
      expect(saveFile).not.toHaveBeenCalled();
    },
  );

  it('연결이 끊기면 위 버튼을 다시 누르게 안내하고, 다시 누르면 안내를 지우고 받는다', async () => {
    let fail = true;
    fakeBackend({
      [PDF_ROUTE]: () => {
        if (fail) throw new TypeError('fetch failed');
        return pdf(`attachment; filename="order-${ORDER_NO}.pdf"`);
      },
    });
    render(<OrderPdfDownload orderNo={ORDER_NO} />);
    fireEvent.click(pdfButton());

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(
      '주문서 PDF를 받지 못했어요. 잠시 후 다시 받아주세요.',
    );
    // 두 문장은 줄을 바꾸고, 같은 일을 하는 버튼(위 PDF 받기)을 또 두지 않는다
    expect(alert.querySelectorAll('br')).toHaveLength(1);
    expect(screen.getAllByRole('button')).toHaveLength(1);

    fail = false;
    fireEvent.click(pdfButton());
    await waitFor(() => expect(saveFile).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
