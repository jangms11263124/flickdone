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
import { ModelFileDownload } from './model-file-download';

const { startDownload } = vi.hoisted(() => ({ startDownload: vi.fn() }));
vi.mock('@/lib/save-file', () => ({ startDownload }));

const FILE_ID = 'fil_model01';
const ROUTE = `GET /api/v1/files/${FILE_ID}/download-url`;
const SIGNED_URL = 'https://storage.example.com/files/a.stl?X-Amz=1';

const signed = () =>
  json(200, {
    url: SIGNED_URL,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    source: 'ORIGINAL',
  });

const button = () =>
  screen.getByRole('button', { name: '품목 1 모델 파일 받기' });

function renderButton() {
  render(<ModelFileDownload fileId={FILE_ID} name="품목 1" />);
}

beforeEach(() => setAccessToken('token'));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  startDownload.mockClear();
});

describe('ModelFileDownload', () => {
  it('원본 서명 URL(purpose 없음)을 받아 내려받기를 시작한다', async () => {
    const calls = fakeBackend({ [ROUTE]: () => signed() });
    renderButton();

    fireEvent.click(button());

    await waitFor(() => expect(startDownload).toHaveBeenCalledWith(SIGNED_URL));
    expect(countCalls(calls, ROUTE)).toBe(1);
    expect(calls[0]?.path).not.toContain('purpose');
    expect(calls[0]?.headers.get('Authorization')).toBe('Bearer token');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('label을 넘기면 툴팁 · 화면 읽기 이름을 바꾼다', () => {
    render(
      <ModelFileDownload
        fileId={FILE_ID}
        name="품목 1"
        label="원본 파일 받기"
      />,
    );

    const original = screen.getByRole('button', {
      name: '품목 1 원본 파일 받기',
    });
    expect(original.getAttribute('title')).toBe('원본 파일 받기');
  });

  it.each([
    [410, 'FILE_DELETED', '파일이 삭제돼 받을 수 없어요.'],
    [404, 'NOT_FOUND', '파일을 찾을 수 없어요.'],
    [503, 'STORAGE_UNAVAILABLE', '파일 저장소에 연결할 수 없어요.'],
  ])('%s %s면 버튼 아래에 알린다', async (status, code, message) => {
    fakeBackend({ [ROUTE]: () => apiError(status, code) });
    renderButton();

    fireEvent.click(button());

    expect((await screen.findByRole('alert')).textContent).toContain(message);
    expect(startDownload).not.toHaveBeenCalled();
    expect(button()).toHaveProperty('disabled', false);
  });
});
