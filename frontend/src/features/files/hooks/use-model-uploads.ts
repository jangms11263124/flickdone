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
import {
  COMPLETE_RETRY_DELAY_MS,
  uploadModelFile,
} from '../utils/upload-model-file';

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

/**
 * 3D 모델 여러 개를 올리고 파일별 상태를 돌려준다 (02 파일 올리기 · 제작 조건의 파일 추가).
 * 형식 · 크기는 올리기 전에 거르고, 나머지는 MAX_PARALLEL_UPLOADS개씩 올린다.
 * 화면을 떠나면 올리던 것을 멈춘다
 */
export function useModelUploads() {
  const [items, dispatch] = useReducer(uploadItemsReducer, []);
  const files = useRef(new Map<string, { file: File; unit: LengthUnit }>());
  const controllers = useRef(new Map<string, AbortController>());
  const skipWaits = useRef(new Map<string, () => void>());
  const limit = useRef(createLimiter(MAX_PARALLEL_UPLOADS));

  useEffect(() => {
    const running = controllers.current;
    return () => {
      for (const controller of running.values()) controller.abort();
    };
  }, []);

  /** 3초를 기다리되 "지금 다시"를 누르면 바로 끝난다 */
  const waitOrSkip = useCallback(
    (key: string, signal?: AbortSignal) =>
      new Promise<void>((resolve, reject) => {
        const cleanUp = () => {
          clearTimeout(timer);
          skipWaits.current.delete(key);
          signal?.removeEventListener('abort', onAbort);
        };
        const finish = () => {
          cleanUp();
          resolve();
        };
        const onAbort = () => {
          cleanUp();
          reject(abortError());
        };
        const timer = setTimeout(finish, COMPLETE_RETRY_DELAY_MS);
        skipWaits.current.set(key, finish);
        signal?.addEventListener('abort', onAbort, { once: true });
      }),
    [],
  );

  const start = useCallback(
    (key: string) => {
      const entry = files.current.get(key);
      if (!entry) return;
      const controller = new AbortController();
      controllers.current.set(key, controller);
      const update = (patch: Partial<Omit<UploadItem, 'key'>>) =>
        dispatch({ type: 'update', key, patch });

      update({ status: 'waiting', progress: 0, message: null });
      limit
        .current(() => {
          if (controller.signal.aborted) throw abortError();
          return uploadModelFile(entry.file, entry.unit, {
            signal: controller.signal,
            onStage: (stage) =>
              update({
                status: stage,
                message: stage === 'retrying' ? RETRYING_MESSAGE : null,
              }),
            onProgress: (progress) => update({ progress }),
            waitBeforeRetry: (signal) => waitOrSkip(key, signal),
          });
        })
        .then((uploaded) =>
          update({ status: 'done', progress: 1, fileId: uploaded.fileId }),
        )
        .catch((error: unknown) => {
          if (isAbort(error)) return;
          update({ status: 'failed', message: uploadErrorMessage(error) });
        })
        .finally(() => {
          if (controllers.current.get(key) === controller) {
            controllers.current.delete(key);
          }
        });
    },
    [waitOrSkip],
  );

  /** 고른 파일을 목록에 넣고 올리기 시작한다. 단위는 올린 뒤 바꿀 수 없다 */
  const add = useCallback(
    (picked: Iterable<File>, unit: LengthUnit) => {
      const added: UploadItem[] = [];
      for (const file of picked) {
        const key = crypto.randomUUID();
        const problem = checkModelFile(file);
        if (!problem) files.current.set(key, { file, unit });
        added.push({
          key,
          name: file.name,
          sizeBytes: file.size,
          status: problem ? 'rejected' : 'waiting',
          progress: 0,
          fileId: null,
          message: problem,
        });
      }
      dispatch({ type: 'add', items: added });
      for (const item of added) {
        if (item.status === 'waiting') start(item.key);
      }
    },
    [start],
  );

  /** 실패한 파일을 처음부터 다시 올린다 */
  const retry = useCallback((key: string) => start(key), [start]);

  /** 마무리 재시도를 기다리지 않고 지금 다시 한다 */
  const retryNow = useCallback((key: string) => {
    skipWaits.current.get(key)?.();
  }, []);

  const remove = useCallback((keys: string[]) => {
    for (const key of keys) {
      controllers.current.get(key)?.abort();
      controllers.current.delete(key);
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

  return {
    items,
    ...summary,
    add,
    retry,
    retryNow,
    remove,
    removeProblems,
  };
}
