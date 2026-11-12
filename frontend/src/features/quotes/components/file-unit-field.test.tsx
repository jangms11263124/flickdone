// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  previewFile,
  previewDownload,
} from '@/features/model-viewer/utils/test-preview';
import {
  fetchFile,
  fetchFileDownloadUrl,
} from '@/features/files/api/files-api';
import { uploadModelFile } from '@/features/files/utils/upload-model-file';
import { FileUnitField } from './file-unit-field';

vi.mock('@/features/files/api/files-api', () => ({
  fetchFile: vi.fn(),
  fetchFileDownloadUrl: vi.fn(),
}));
vi.mock('@/features/files/utils/upload-model-file', () => ({
  uploadModelFile: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function setup(
  onReplace = vi.fn().mockResolvedValue(undefined),
  sizeBytes = previewFile.sizeBytes,
) {
  vi.mocked(fetchFile).mockResolvedValue({
    ...previewFile,
    sizeBytes,
    unit: 'MM',
  });
  vi.mocked(fetchFileDownloadUrl).mockResolvedValue(
    previewDownload('ORIGINAL'),
  );
  vi.mocked(uploadModelFile).mockResolvedValue({
    ...previewFile,
    fileId: 'fil_new',
    unit: 'INCH',
  });
  const download = vi
    .fn()
    .mockImplementation(async () => new Response('original model'));
  vi.stubGlobal('fetch', download);
  const onPendingChange = vi.fn();
  const view = render(
    <FileUnitField
      fileId="fil_1"
      disabled={false}
      onReplace={onReplace}
      onPendingChange={onPendingChange}
    />,
  );
  await waitFor(() =>
    expect(
      (screen.getByRole('radio', { name: 'inch' }) as HTMLInputElement)
        .disabled,
    ).toBe(false),
  );
  return { ...view, onReplace, onPendingChange, download };
}

it('선택한 원본을 지정한 단위로 다시 올린 뒤 품목 파일을 교체한다', async () => {
  const { onReplace, download, onPendingChange } = await setup();
  fireEvent.click(screen.getByRole('radio', { name: 'mm' }));
  expect(download).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('radio', { name: 'inch' }));
  await waitFor(() => expect(onReplace).toHaveBeenCalledWith('fil_new'));
  const [file, unit] = vi.mocked(uploadModelFile).mock.calls[0];
  expect(file.name).toBe('part.obj');
  expect(unit).toBe('INCH');
  expect(download).toHaveBeenCalledWith(
    previewDownload('ORIGINAL').url,
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
  await waitFor(() => expect(onPendingChange).toHaveBeenLastCalledWith(false));
});

it('20MB 이상이면 변경 전에 전송 시간 안내를 보이고 처리 중 상태를 알린다', async () => {
  const { download } = await setup(undefined, 20 * 1024 * 1024);
  expect(
    screen.getByText(/단위를 바꾸는 데 시간이 걸릴 수 있어요/),
  ).toBeTruthy();
  download.mockImplementation(() => new Promise<Response>(() => {}));
  fireEvent.click(screen.getByRole('radio', { name: 'inch' }));
  expect(screen.getByRole('status').textContent).toContain(
    '원본 파일을 내려받아 다시 올리고 있어요',
  );
});

it('교체 실패 시 원래 단위를 유지하고 다시 시도할 수 있다', async () => {
  const { onReplace } = await setup(
    vi.fn().mockRejectedValue(new Error('replace failed')),
  );
  fireEvent.click(screen.getByRole('radio', { name: 'inch' }));
  expect(await screen.findByRole('alert')).toHaveProperty(
    'textContent',
    expect.stringContaining('기존 파일은 유지'),
  );
  expect(
    (screen.getByRole('radio', { name: 'mm' }) as HTMLInputElement).checked,
  ).toBe(true);
  onReplace.mockResolvedValue(undefined);
  fireEvent.click(screen.getByRole('radio', { name: 'inch' }));
  await waitFor(() => expect(onReplace).toHaveBeenCalledTimes(2));
});

it('unmount 중 다운로드가 끝나도 파일을 올리거나 교체하지 않는다', async () => {
  const { unmount, download, onReplace } = await setup();
  let finish!: (value: Response) => void;
  download.mockImplementation(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  fireEvent.click(screen.getByRole('radio', { name: 'inch' }));
  await waitFor(() => expect(download).toHaveBeenCalledTimes(1));
  unmount();
  finish(new Response('original'));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(uploadModelFile).not.toHaveBeenCalled();
  await waitFor(() => expect(download).toHaveBeenCalledTimes(1));
  expect(onReplace).not.toHaveBeenCalled();
});
