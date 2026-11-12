import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, NETWORK_ERROR } from '@/lib/api';
import type { UploadedFile } from '../api/files-api';
import {
  COMPLETE_RETRY_LIMIT,
  uploadFile,
  uploadModelFile,
  waitBeforeRetry,
  type UploadDeps,
  type UploadStage,
} from './upload-model-file';

const uploaded = { fileId: 'fil_1', status: 'UPLOADED' } as UploadedFile;

const inFiveMinutes = () => new Date(Date.now() + 300_000).toISOString();

function fakeDeps(
  complete: UploadDeps['completeUpload'],
  expiresAt = inFiveMinutes(),
) {
  return {
    requestUploadUrl: vi.fn<UploadDeps['requestUploadUrl']>(async () => ({
      fileId: 'fil_1',
      uploadUrl: 'https://storage.test/uploads/1.stl',
      contentType: 'model/stl',
      expiresAt,
    })),
    putToStorage: vi.fn<UploadDeps['putToStorage']>(
      async (_target, _file, options) => {
        options?.onProgress?.(0.5);
        options?.onProgress?.(1);
      },
    ),
    completeUpload: vi.fn(complete),
    // 시험이 3초씩 기다리지 않게 바로 끝낸다 (기다리는 시간은 맨 아래 시험이 실제 함수로 본다)
    waitBeforeRetry: vi.fn<UploadDeps['waitBeforeRetry']>(async () => {}),
  };
}

function run(deps: UploadDeps) {
  const stages: UploadStage[] = [];
  const progress: number[] = [];
  const file = new File(['solid a'], 'bracket.stl');
  const result = uploadModelFile(
    file,
    'INCH',
    {
      onStage: (stage) => stages.push(stage),
      onProgress: (ratio) => progress.push(ratio),
    },
    deps,
  );
  return { result, stages, progress };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('uploadModelFile', () => {
  it('서명 URL → 저장소 PUT → 완료 알리기 순서로 올린다', async () => {
    const deps = fakeDeps(async () => uploaded);
    const { result, stages, progress } = run(deps);

    await expect(result).resolves.toBe(uploaded);
    expect(deps.requestUploadUrl).toHaveBeenCalledWith(
      { fileName: 'bracket.stl', sizeBytes: 7, kind: 'MODEL', unit: 'INCH' },
      undefined,
    );
    expect(deps.putToStorage.mock.calls[0]?.[0]).toMatchObject({
      contentType: 'model/stl',
    });
    expect(deps.completeUpload).toHaveBeenCalledWith('fil_1', undefined);
    expect(stages).toEqual(['sending', 'finishing']);
    expect(progress).toEqual([0.5, 1]);
  });

  it('완료 알리기가 저장소 문제(503)면 같은 파일로 기다렸다가 다시 부른다', async () => {
    let calls = 0;
    const deps = fakeDeps(async () => {
      calls += 1;
      if (calls < 3) throw new ApiError(503, 'STORAGE_UNAVAILABLE', '');
      return uploaded;
    });
    const { result, stages } = run(deps);

    await expect(result).resolves.toBe(uploaded);
    expect(deps.requestUploadUrl).toHaveBeenCalledTimes(1);
    expect(deps.putToStorage).toHaveBeenCalledTimes(1);
    expect(deps.waitBeforeRetry).toHaveBeenCalledTimes(2);
    expect(stages).toEqual([
      'sending',
      'finishing',
      'retrying',
      'finishing',
      'retrying',
      'finishing',
    ]);
  });

  it('먼저 간 완료 알리기가 아직 복사 중(409 FILE_NOT_READY)이면 기다렸다가 다시 부른다', async () => {
    let calls = 0;
    const deps = fakeDeps(async () => {
      calls += 1;
      if (calls === 1) throw new ApiError(409, 'FILE_NOT_READY', '');
      return uploaded;
    });
    const { result, stages } = run(deps);

    await expect(result).resolves.toBe(uploaded);
    expect(deps.putToStorage).toHaveBeenCalledTimes(1);
    expect(deps.waitBeforeRetry).toHaveBeenCalledTimes(1);
    expect(stages).toEqual(['sending', 'finishing', 'retrying', 'finishing']);
  });

  it('연결이 끊겨도 완료 알리기는 다시 부른다', async () => {
    let calls = 0;
    const deps = fakeDeps(async () => {
      calls += 1;
      if (calls === 1) throw new ApiError(0, NETWORK_ERROR, '');
      return uploaded;
    });

    await expect(run(deps).result).resolves.toBe(uploaded);
    expect(deps.completeUpload).toHaveBeenCalledTimes(2);
  });

  it('다시 부르기는 정해진 횟수까지만 하고 마지막 오류를 던진다', async () => {
    const deps = fakeDeps(async () => {
      throw new ApiError(503, 'STORAGE_UNAVAILABLE', '');
    });

    await expect(run(deps).result).rejects.toMatchObject({
      code: 'STORAGE_UNAVAILABLE',
    });
    expect(deps.completeUpload).toHaveBeenCalledTimes(COMPLETE_RETRY_LIMIT + 1);
  });

  it('형식 · 크기 거절 같은 오류는 다시 부르지 않는다', async () => {
    const deps = fakeDeps(async () => {
      throw new ApiError(413, 'FILE_TOO_LARGE', '');
    });
    const { result } = run(deps);

    await expect(result).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });
    expect(deps.completeUpload).toHaveBeenCalledTimes(1);
    expect(deps.waitBeforeRetry).not.toHaveBeenCalled();
  });

  it('서버가 올린 파일을 못 찾으면 유효한 같은 URL로 한 번만 다시 보낸다', async () => {
    let calls = 0;
    const deps = fakeDeps(async () => {
      calls += 1;
      if (calls === 1) throw new ApiError(409, 'UPLOAD_NOT_FOUND', '');
      return uploaded;
    });
    const { result, stages } = run(deps);

    await expect(result).resolves.toBe(uploaded);
    expect(deps.requestUploadUrl).toHaveBeenCalledTimes(1);
    expect(deps.putToStorage).toHaveBeenCalledTimes(2);
    expect(deps.putToStorage.mock.calls[1]?.[0]).toMatchObject({
      uploadUrl: 'https://storage.test/uploads/1.stl',
    });
    expect(stages).toEqual(['sending', 'finishing', 'sending', 'finishing']);
  });

  it('다시 보낸 뒤에도 못 찾으면 더 보내지 않고 오류를 던진다', async () => {
    const deps = fakeDeps(async () => {
      throw new ApiError(409, 'UPLOAD_NOT_FOUND', '');
    });

    await expect(run(deps).result).rejects.toMatchObject({
      code: 'UPLOAD_NOT_FOUND',
    });
    expect(deps.putToStorage).toHaveBeenCalledTimes(2);
    expect(deps.completeUpload).toHaveBeenCalledTimes(2);
  });

  it('서명 URL이 만료됐으면 다시 보내지 않는다', async () => {
    const deps = fakeDeps(
      async () => {
        throw new ApiError(409, 'UPLOAD_NOT_FOUND', '');
      },
      new Date(Date.now() - 1000).toISOString(),
    );

    await expect(run(deps).result).rejects.toMatchObject({
      code: 'UPLOAD_NOT_FOUND',
    });
    expect(deps.putToStorage).toHaveBeenCalledTimes(1);
  });

  it('저장소로 보내다 실패하면 완료 알리기를 부르지 않는다', async () => {
    const deps = fakeDeps(async () => uploaded);
    deps.putToStorage.mockRejectedValueOnce(
      new ApiError(403, 'STORAGE_UPLOAD_FAILED', ''),
    );

    await expect(run(deps).result).rejects.toMatchObject({
      code: 'STORAGE_UPLOAD_FAILED',
    });
    expect(deps.completeUpload).not.toHaveBeenCalled();
  });

  it('마무리가 저장소 문제면 3초 뒤 저절로 다시 부른다', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const deps = {
      ...fakeDeps(async () => {
        calls += 1;
        if (calls === 1) throw new ApiError(503, 'STORAGE_UNAVAILABLE', '');
        return uploaded;
      }),
      waitBeforeRetry,
    };
    const { result, stages } = run(deps);

    // 화면 문구(RETRYING_MESSAGE)가 '3초 뒤'라 상수 대신 3000ms를 그대로 쓴다
    await vi.advanceTimersByTimeAsync(2999);
    expect(deps.completeUpload).toHaveBeenCalledTimes(1);
    expect(stages.at(-1)).toBe('retrying');

    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBe(uploaded);
    expect(deps.completeUpload).toHaveBeenCalledTimes(2);
  });
});

describe('waitBeforeRetry', () => {
  it('업로드를 멈추면 기다리지 않고 AbortError로 끝난다', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const waiting = waitBeforeRetry(controller.signal);

    controller.abort();

    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('이미 멈춘 업로드는 기다리지 않는다', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    controller.abort();

    await expect(waitBeforeRetry(controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('uploadFile', () => {
  it('사양서는 SPEC_DOC으로 같은 순서를 밟는다 (단위는 MM)', async () => {
    const deps = fakeDeps(async () => uploaded);
    const file = new File(['%PDF'], 'spec.pdf');

    await expect(
      uploadFile(file, { kind: 'SPEC_DOC', unit: 'MM' }, {}, deps),
    ).resolves.toBe(uploaded);
    expect(deps.requestUploadUrl).toHaveBeenCalledWith(
      { fileName: 'spec.pdf', sizeBytes: 4, kind: 'SPEC_DOC', unit: 'MM' },
      undefined,
    );
    expect(deps.completeUpload).toHaveBeenCalledWith('fil_1', undefined);
  });
});
