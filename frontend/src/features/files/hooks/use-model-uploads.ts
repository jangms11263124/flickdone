'use client';

import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import { checkModelFile, type LengthUnit } from '../utils/model-file';
import {
  RETRYING_MESSAGE,
  uploadErrorMessage,
} from '../utils/upload-error-message';
import {
  isProblem,
  summarizeUploads,
  uploadItemsReducer,
  type UploadItem,
} from '../utils/upload-items';
import { uploadModelFile } from '../utils/upload-model-file';
import type { UploadedFile } from '../api/files-api';

/** 동시에 올리는 파일 수. 업로드 URL 호출 제한(회원 1분 60번)과 브라우저 연결 수를 넘지 않게 둔다 */
const MAX_PARALLEL_UPLOADS = 3;

function abortError() {
  return new DOMException('업로드를 멈췄어요.', 'AbortError');
}

function isAbort(error: unknown) {
  return error instanceof DOMException && error.name === 'AbortError';
}

/** 차례가 오면 resolve되는 대기열. 빠진 파일은 차례가 와도 signal로 바로 끝난다 */
function createLimiter(max: number) {
  let active = 0;
  const queue: (() => void)[] = [];
  return async function run<T>(task: () => Promise<T>): Promise<T> {
    if (active >= max)
      await new Promise<void>((resolve) => queue.push(resolve));
    active += 1;
    try {
      return await task();
    } finally {
      active -= 1;
      queue.shift()?.();
    }
  };
}

type UseModelUploadsOptions = {
  /** 목록에 둘 수 있는 파일 수 (걸러졌거나 실패한 파일은 세지 않음). 넘는 파일은 올리지 않고 거른다 */
  maxFiles?: number;
  /** maxFiles를 넘어 거를 때 문구. 남은 자리를 maxFiles로 넘기는 화면은 전체 상한을 알려 준다 */
  limitMessage?: string;
};

/**
 * 3D 모델 여러 개를 올리고 파일별 상태를 돌려준다 (02 모델 준비 · 제작 조건의 파일 추가).
 * 형식 · 크기 · 개수는 올리기 전에 거르고, 나머지는 MAX_PARALLEL_UPLOADS개씩 올린다.
 * 화면을 떠나면 올리던 것을 멈춘다
 */
export function useModelUploads({
  maxFiles = Infinity,
  limitMessage = `파일은 ${maxFiles}개까지 넣을 수 있어요.`,
}: UseModelUploadsOptions = {}) {
  const [items, dispatch] = useReducer(uploadItemsReducer, []);
  // 목록 키. 화면 안에서만 쓰므로 순번이면 된다 (crypto.randomUUID는 HTTPS · localhost에서만 있음)
  const lastKey = useRef(0);
  const files = useRef(new Map<string, File>());
  const controllers = useRef(new Map<string, AbortController>());
  const running = useRef(new Map<string, Promise<UploadedFile | null>>());
  const limit = useRef(createLimiter(MAX_PARALLEL_UPLOADS));

  useEffect(() => {
    const running = controllers.current;
    return () => {
      for (const controller of running.values()) controller.abort();
    };
  }, []);

  const start = useCallback((key: string, unit: LengthUnit) => {
    const pending = running.current.get(key);
    if (pending) return pending;
    const file = files.current.get(key);
    if (!file) return Promise.resolve(null);
    const controller = new AbortController();
    controllers.current.set(key, controller);
    const update = (patch: Partial<Omit<UploadItem, 'key'>>) => {
      if (controllers.current.get(key) === controller)
        dispatch({ type: 'update', key, patch });
    };

    update({ status: 'waiting', progress: 0, message: null });
    const pendingUpload = limit
      .current(() => {
        if (controller.signal.aborted) throw abortError();
        return uploadModelFile(file, unit, {
          signal: controller.signal,
          onStage: (stage) =>
            update({
              status: stage,
              message: stage === 'retrying' ? RETRYING_MESSAGE : null,
            }),
          onProgress: (progress) => update({ progress }),
        });
      })
      .then((file) => {
        if (controller.signal.aborted) return null;
        update({ status: 'done', progress: 1, fileId: file.fileId });
        return file;
      })
      .catch((error: unknown) => {
        if (!isAbort(error))
          update({ status: 'failed', message: uploadErrorMessage(error) });
        return null;
      })
      .finally(() => {
        if (controllers.current.get(key) === controller) {
          controllers.current.delete(key);
          running.current.delete(key);
        }
      });
    running.current.set(key, pendingUpload);
    return pendingUpload;
  }, []);

  /**
   * 고른 파일을 검증해 mm 단위로 목록에 넣는다. uploadSelected를 부를 때까지 브라우저에 보관한다.
   * extraRoom: 올린 뒤 다른 품목을 빼는 바꾸기처럼 개수가 늘지 않는 파일에 더 내줄 자리
   */
  const add = useCallback(
    (picked: Iterable<File>, extraRoom = 0) => {
      const added: UploadItem[] = [];
      let room =
        maxFiles + extraRoom - items.filter((item) => !isProblem(item)).length;
      for (const file of picked) {
        lastKey.current += 1;
        const key = `upload-${lastKey.current}`;
        const problem =
          checkModelFile(file) ?? (room > 0 ? null : limitMessage);
        if (!problem) {
          room -= 1;
          files.current.set(key, file);
        }
        added.push({
          key,
          name: file.name,
          unit: 'MM',
          sizeBytes: file.size,
          status: problem ? 'rejected' : 'selected',
          progress: 0,
          fileId: null,
          message: problem,
        });
      }
      dispatch({ type: 'add', items: added });
      const accepted: string[] = [];
      for (const item of added) {
        if (item.status === 'rejected') continue;
        accepted.push(item.key);
      }
      return accepted;
    },
    [items, limitMessage, maxFiles],
  );

  /** 올린 뒤의 다음 단계(품목 넣기 등)가 실패한 파일을 실패로 표시한다. 다시 시도하면 처음부터 올린다 */
  const fail = useCallback((key: string, message: string) => {
    dispatch({ type: 'update', key, patch: { status: 'failed', message } });
  }, []);

  /**
   * 칩 이름을 바꾼다 (4차 QA 8번). 올린 파일은 서버에 저장한 뒤 부른다.
   * 아직 올리지 않은 파일(고르기만 함 · 올리지 못함)은 들고 있는 파일 이름을 바꿔, 올릴 때 그 이름으로 올린다
   */
  const rename = useCallback((key: string, name: string) => {
    const file = files.current.get(key);
    if (file && !running.current.has(key))
      files.current.set(
        key,
        new File([file], name, {
          type: file.type,
          lastModified: file.lastModified,
        }),
      );
    dispatch({ type: 'update', key, patch: { name } });
  }, []);

  /** 실패한 파일을 처음부터 다시 올린다 */
  const retry = useCallback(
    (key: string) =>
      start(key, items.find((item) => item.key === key)?.unit ?? 'MM'),
    [items, start],
  );

  const setUnit = useCallback(
    (key: string, unit: LengthUnit) => {
      if (controllers.current.has(key)) return;
      if (items.find((item) => item.key === key)?.status !== 'selected') return;
      dispatch({ type: 'update', key, patch: { unit } });
    },
    [items],
  );

  const uploadSelected = useCallback(async () => {
    const ready = await Promise.all(
      items
        .filter(
          (item) =>
            item.status === 'selected' ||
            (item.status === 'done' && item.fileId),
        )
        .map(async (item) => {
          const fileId =
            item.status === 'done'
              ? item.fileId
              : (await start(item.key, item.unit ?? 'MM'))?.fileId;
          return fileId ? { key: item.key, fileId } : null;
        }),
    );
    if (ready.some((item) => item === null)) return null;
    return ready.filter(
      (item): item is { key: string; fileId: string } => item !== null,
    );
  }, [items, start]);

  const remove = useCallback((keys: string[]) => {
    for (const key of keys) {
      controllers.current.get(key)?.abort();
      controllers.current.delete(key);
      running.current.delete(key);
      files.current.delete(key);
    }
    dispatch({ type: 'remove', keys });
  }, []);

  /** 걸러졌거나 실패한 파일을 모두 뺀다 → 나머지 파일로 계속 */
  const removeProblems = useCallback(
    () => remove(items.filter(isProblem).map((item) => item.key)),
    [items, remove],
  );

  const summary = useMemo(() => summarizeUploads(items), [items]);

  /** 고른 원본 파일(올리기 전에 걸러진 파일은 없음). 올리는 동안에도 화면에서 바로 3D로 보이는 데 쓴다 (S15P31D110-344) */
  const fileOf = useCallback(
    (key: string): File | undefined => files.current.get(key),
    [],
  );
  /** 올릴 때 고른 단위. 미리보기 바닥 눈금을 실제 크기로 깔 때 쓴다 (S15P31D110-370) */
  const unitOf = useCallback(
    (key: string): LengthUnit | undefined =>
      files.current.has(key)
        ? items.find((item) => item.key === key)?.unit
        : undefined,
    [items],
  );

  return {
    items,
    ...summary,
    add,
    setUnit,
    uploadSelected,
    retry,
    remove,
    removeProblems,
    fail,
    rename,
    fileOf,
    unitOf,
  };
}
