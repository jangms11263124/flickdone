// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UploadedFile } from '../api/files-api';
import { uploadModelFile } from '../utils/upload-model-file';
import { useModelUploads } from './use-model-uploads';

vi.mock('../utils/upload-model-file', () => ({ uploadModelFile: vi.fn() }));
const upload = vi.mocked(uploadModelFile);
const model = (name: string) => new File(['solid model'], name);
const uploaded = (fileId: string) =>
  ({ fileId, status: 'UPLOADED' }) as UploadedFile;

beforeEach(() => {
  upload.mockReset();
  upload.mockImplementation(async (file) => uploaded(`fil_${file.name}`));
});
afterEach(cleanup);

describe('useModelUploads', () => {
  it('선택한 파일을 mm로 미리 보며 확인 전에는 업로드하지 않는다', () => {
    const { result } = renderHook(() => useModelUploads());
    const file = model('first.stl');
    act(() => {
      result.current.add([file]);
    });
    expect(upload).not.toHaveBeenCalled();
    expect(result.current.selectedCount).toBe(1);
    expect(result.current.busy).toBe(false);
    expect(result.current.fileOf('upload-1')).toBe(file);
    expect(result.current.unitOf('upload-1')).toBe('MM');
  });

  it('파일별 원본 단위를 보존하고 확인한 단위와 파일 순서로 업로드한다', async () => {
    const { result } = renderHook(() => useModelUploads());
    act(() => {
      result.current.add([model('first.stl'), model('second.obj')]);
    });
    act(() => {
      result.current.setUnit('upload-2', 'INCH');
    });
    expect(result.current.unitOf('upload-1')).toBe('MM');
    expect(result.current.unitOf('upload-2')).toBe('INCH');
    await act(async () => {
      expect(await result.current.uploadSelected()).toEqual([
        { key: 'upload-1', fileId: 'fil_first.stl' },
        { key: 'upload-2', fileId: 'fil_second.obj' },
      ]);
    });
    expect(upload.mock.calls.map(([file, unit]) => [file.name, unit])).toEqual([
      ['first.stl', 'MM'],
      ['second.obj', 'INCH'],
    ]);
    expect(result.current.selectedCount).toBe(0);
    act(() => {
      result.current.setUnit('upload-2', 'MM');
    });
    expect(result.current.unitOf('upload-2')).toBe('INCH');
  });

  it('올리기 전에 바꾼 이름으로 올린다 (4차 QA 8번)', async () => {
    const { result } = renderHook(() => useModelUploads());
    act(() => {
      result.current.add([model('first.stl')]);
    });
    act(() => {
      result.current.rename('upload-1', '우리 집 고양이.stl');
    });
    expect(result.current.items[0]?.name).toBe('우리 집 고양이.stl');
    expect(result.current.fileOf('upload-1')?.name).toBe('우리 집 고양이.stl');
    await act(async () => {
      await result.current.uploadSelected();
    });
    expect(upload.mock.calls[0]?.[0].name).toBe('우리 집 고양이.stl');
  });

  it('형식·개수 검사를 선택 시 적용하고 제거한 파일은 업로드하지 않는다', async () => {
    const { result } = renderHook(() => useModelUploads({ maxFiles: 1 }));
    act(() => {
      result.current.add([
        model('bad.txt'),
        model('first.stl'),
        model('second.stl'),
      ]);
    });
    expect(result.current.items.map(({ status }) => status)).toEqual([
      'rejected',
      'selected',
      'rejected',
    ]);
    act(() => {
      result.current.remove(['upload-2']);
    });
    await act(async () => {
      expect(await result.current.uploadSelected()).toEqual([]);
    });
    expect(upload).not.toHaveBeenCalled();
  });

  it('중복 실행은 진행 중 업로드를 공유하며 원본 단위를 잠근다', async () => {
    let finish: ((value: UploadedFile) => void) | undefined;
    upload.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { result } = renderHook(() => useModelUploads());
    act(() => {
      result.current.add([model('first.stl')]);
    });
    let first: ReturnType<typeof result.current.uploadSelected>;
    let second: ReturnType<typeof result.current.uploadSelected>;
    act(() => {
      first = result.current.uploadSelected();
      second = result.current.uploadSelected();
      result.current.setUnit('upload-1', 'INCH');
    });
    expect(upload).toHaveBeenCalledTimes(1);
    expect(result.current.unitOf('upload-1')).toBe('MM');
    await act(async () => {
      finish?.(uploaded('fil_1'));
      expect(await first!).toEqual(await second!);
    });
  });

  it('일부 업로드 실패는 다음 단계 진입을 멈추며 재시도 시 원본 단위를 보존한다', async () => {
    upload
      .mockResolvedValueOnce(uploaded('fil_1'))
      .mockRejectedValueOnce(new Error('network'));
    const { result } = renderHook(() => useModelUploads());
    act(() => {
      result.current.add([model('first.stl'), model('second.stl')]);
    });
    act(() => {
      result.current.setUnit('upload-2', 'INCH');
    });
    await act(async () => {
      expect(await result.current.uploadSelected()).toBeNull();
    });
    expect(result.current.items.map(({ status }) => status)).toEqual([
      'done',
      'failed',
    ]);
    await act(async () => {
      await result.current.retry('upload-2');
    });
    expect(upload.mock.calls[2][1]).toBe('INCH');
    expect(result.current.items.map(({ status }) => status)).toEqual([
      'done',
      'done',
    ]);
  });

  it('파일 제거 뒤 늦게 완료된 업로드는 목록을 되살리지 않는다', async () => {
    let finish: ((value: UploadedFile) => void) | undefined;
    upload.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { result } = renderHook(() => useModelUploads());
    act(() => {
      result.current.add([model('first.stl')]);
    });
    let pending: ReturnType<typeof result.current.uploadSelected>;
    act(() => {
      pending = result.current.uploadSelected();
    });
    act(() => {
      result.current.remove(['upload-1']);
    });
    await act(async () => {
      finish?.(uploaded('fil_1'));
      expect(await pending!).toBeNull();
    });
    expect(result.current.items).toEqual([]);
  });

  it('확인 뒤에도 동시에 보내는 파일은 세 개까지다', async () => {
    const finish: (() => void)[] = [];
    upload.mockImplementation(
      (file) =>
        new Promise((resolve) => {
          finish.push(() => resolve(uploaded(`fil_${file.name}`)));
        }),
    );
    const { result } = renderHook(() => useModelUploads());
    act(() => {
      result.current.add(['a.stl', 'b.stl', 'c.stl', 'd.stl'].map(model));
    });
    let pending: ReturnType<typeof result.current.uploadSelected>;
    act(() => {
      pending = result.current.uploadSelected();
    });
    expect(upload).toHaveBeenCalledTimes(3);
    await act(async () => {
      finish[0]();
      await Promise.resolve();
    });
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(4));
    await act(async () => {
      finish.slice(1).forEach((done) => done());
      expect(await pending!).toHaveLength(4);
    });
  });
});
