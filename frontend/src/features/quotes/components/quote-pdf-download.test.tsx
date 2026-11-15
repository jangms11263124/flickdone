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
import { useSessionStore } from '@/features/auth/stores/session-store';
import { QuotePdfDownload } from './quote-pdf-download';

const { saveFile, router } = vi.hoisted(() => ({
  saveFile: vi.fn(),
  router: { push: vi.fn() },
}));
vi.mock('@/lib/save-file', () => ({ saveFile }));
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/quotes/Q-1',
}));

const PDF_ROUTE = 'GET /api/v1/quotes/Q-1/pdf';

function pdf(disposition?: string): Response {
  const headers = new Headers({ 'Content-Type': 'application/pdf' });
  if (disposition) headers.set('Content-Disposition', disposition);
  // jsdom의 Blob은 Node Response 본문으로 읽히지 않아 글자로 준다
  return new Response('%PDF-1.4', { status: 200, headers });
}

function renderButton(onReload = vi.fn()) {
  render(
    <QuotePdfDownload
      quote={{ quoteNo: 'Q-1', revisionNo: 2 }}
      onReload={onReload}
    />,
  );
  return onReload;
}

const pdfButton = () =>
  screen.getByRole('button', { name: /견적서 PDF 받기|받는 중/ });

beforeEach(() => setAccessToken('token'));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  saveFile.mockClear();
  router.push.mockClear();
  useSessionStore.setState({ status: 'loading', user: null });
});

describe('QuotePdfDownload', () => {
  it('비회원이 누르면 PDF를 부르지 않고 이 견적서로 돌아오는 로그인으로 보낸다 (2차 QA 15)', () => {
    useSessionStore.setState({ status: 'guest', user: null });
    const calls = fakeBackend({ [PDF_ROUTE]: () => pdf() });
    renderButton();

    fireEvent.click(pdfButton());

    expect(router.push).toHaveBeenCalledWith('/login?next=%2Fquotes%2FQ-1');
    expect(calls).toHaveLength(0);
  });

  it('보조 버튼(테두리)이고, 누르면 견적서 PDF를 받아 응답 헤더의 이름으로 저장한다', async () => {
    const calls = fakeBackend({
      [PDF_ROUTE]: () => pdf('attachment; filename="quote-Q-1-r2.pdf"'),
    });
    renderButton();

    expect(pdfButton().dataset.variant).toBe('secondary');
    fireEvent.click(pdfButton());

    await waitFor(() => expect(saveFile).toHaveBeenCalledTimes(1));
    const [blob, name] = saveFile.mock.calls[0] as [Blob, string];
    expect(name).toBe('quote-Q-1-r2.pdf');
    expect(await blob.text()).toBe('%PDF-1.4');
    expect(calls[0]?.headers.get('Authorization')).toBe('Bearer token');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('응답에 파일 이름이 없으면 같은 규칙(quote-견적번호-r차수.pdf)으로 짓는다', async () => {
    fakeBackend({ [PDF_ROUTE]: () => pdf() });
    renderButton();
    fireEvent.click(pdfButton());
    await waitFor(() =>
      expect(saveFile).toHaveBeenCalledWith(
        expect.anything(),
        'quote-Q-1-r2.pdf',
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
    renderButton();

    fireEvent.click(pdfButton());
    fireEvent.click(pdfButton());
    await waitFor(() =>
      expect(pdfButton().getAttribute('aria-busy')).toBe('true'),
    );
    expect(pdfButton()).toHaveProperty('disabled', true);
    expect(pdfButton().textContent).toBe('받는 중');
    expect(countCalls(calls, PDF_ROUTE)).toBe(1);

    finish(pdf('attachment; filename="quote-Q-1-r2.pdf"'));
    await waitFor(() =>
      expect(pdfButton().getAttribute('aria-busy')).toBeNull(),
    );
    expect(pdfButton()).toHaveProperty('disabled', false);
    expect(saveFile).toHaveBeenCalledTimes(1);
  });

  it('상태가 바뀌어 받을 수 없으면(409) 알리고, 견적서를 다시 불러오게 한다', async () => {
    fakeBackend({
      [PDF_ROUTE]: () => apiError(409, 'QUOTE_PDF_UNAVAILABLE'),
    });
    const onReload = renderButton();
    fireEvent.click(pdfButton());

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('지금은 견적서 PDF를 받을 수 없어요.');
    const reload = screen.getByRole('button', { name: '견적서 다시 불러오기' });
    expect(reload.dataset.variant).toBe('soft');
    fireEvent.click(reload);
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(saveFile).not.toHaveBeenCalled();
  });

  it('견적을 찾을 수 없으면(404) 알리고, 견적서를 다시 불러오게 한다', async () => {
    fakeBackend({ [PDF_ROUTE]: () => apiError(404, 'NOT_FOUND') });
    renderButton();
    fireEvent.click(pdfButton());

    expect((await screen.findByRole('alert')).textContent).toContain(
      '견적서를 찾을 수 없어요.',
    );
    expect(
      screen.getByRole('button', { name: '견적서 다시 불러오기' }),
    ).toBeTruthy();
  });

  it('연결이 끊기면 위 버튼을 다시 누르게 안내하고, 다시 누르면 안내를 지우고 받는다', async () => {
    let fail = true;
    fakeBackend({
      [PDF_ROUTE]: () => {
        if (fail) throw new TypeError('fetch failed');
        return pdf('attachment; filename="quote-Q-1-r2.pdf"');
      },
    });
    renderButton();
    fireEvent.click(pdfButton());

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(
      '견적서 PDF를 받지 못했어요. 잠시 후 다시 받아주세요.',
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
