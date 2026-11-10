// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import { apiError, fakeBackend, json } from '@/lib/api/test-backend';
import { saveFile } from '@/lib/save-file';
import { ReviewSpecFile } from './review-spec-file';

vi.mock('@/lib/save-file', () => ({ saveFile: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  setAccessToken(null);
});

const spec = {
  fileId: 'fil_drawing',
  name: 'drawing.pdf',
  format: 'PDF',
  deleted: false,
} as const;
const downloadPath = '/api/v1/files/fil_drawing/download-url';

it('만료된 주소를 다시 발급하고 분석 없이 사양서 원본만 받는다', async () => {
  setAccessToken('staff-test-token');
  const issueUrl = vi
    .fn()
    .mockReturnValueOnce(
      json(200, {
        url: 'https://storage.example.test/expired',
        expiresAt: new Date(0).toISOString(),
        source: 'ORIGINAL',
      }),
    )
    .mockReturnValueOnce(
      json(200, {
        url: 'https://storage.example.test/spec',
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
        source: 'ORIGINAL',
      }),
    );
  const calls = fakeBackend({
    [`GET ${downloadPath}`]: issueUrl,
    'GET /spec': () => new Response('drawing'),
  });
  render(<ReviewSpecFile file={spec} />);
  expect(calls).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: '사양서 다운로드' }));
  await waitFor(() =>
    expect(saveFile).toHaveBeenCalledWith(expect.any(Blob), 'drawing.pdf'),
  );
  expect(calls.map(({ path }) => path)).toEqual([
    downloadPath,
    downloadPath,
    '/spec',
  ]);
  expect(calls[0]?.headers.get('Authorization')).toBe(
    'Bearer staff-test-token',
  );
  expect(calls[2]?.credentials).toBe('omit');
  expect(calls[2]?.headers.has('Authorization')).toBe(false);
});

it('첨부가 없거나 삭제된 사양서에는 다운로드 버튼이 없다', () => {
  const { rerender } = render(<ReviewSpecFile file={null} />);
  expect(screen.getByText('첨부 사양서 없음')).toBeTruthy();
  rerender(<ReviewSpecFile file={{ ...spec, deleted: true }} />);
  expect(screen.getByText('삭제된 사양서예요.')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
});

it('파일 접근 오류를 알린다', async () => {
  fakeBackend({ [`GET ${downloadPath}`]: () => apiError(403, 'FORBIDDEN') });
  render(<ReviewSpecFile file={spec} />);
  fireEvent.click(screen.getByRole('button', { name: '사양서 다운로드' }));
  expect((await screen.findByRole('alert')).textContent).toContain('접근 권한');
  expect(saveFile).not.toHaveBeenCalled();
});
