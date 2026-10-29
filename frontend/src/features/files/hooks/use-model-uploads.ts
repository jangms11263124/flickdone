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

type UseModelUploadsOptions = {
  /** 목록에 둘 수 있는 파일 수 (걸러졌거나 실패한 파일은 세지 않음). 넘는 파일은 올리지 않고 거른다 */
  maxFiles?: number;
  /** maxFiles를 넘어 거를 때 문구. 남은 자리를 maxFiles로 넘기는 화면은 전체 상한을 알려 준다 */
  limitMessage?: string;
  /** 파일 하나가 서버 확인까지 끝났을 때 (제작 조건 화면은 이때 품목으로 넣는다) */
  onUploaded?: (fileId: string, key: string) => void;
};

/**
 * 3D 모델 여러 개를 올리고 파일별 상태를 돌려준다 (02 파일 올리기 · 제작 조건의 파일 추가).
 * 형식 · 크기 · 개수는 올리기 전에 거르고, 나머지는 MAX_PARALLEL_UPLOADS개씩 올린다.
 * 화면을 떠나면 올리던 것을 멈춘다
 */
export function useModelUploads({
  maxFiles = Infinity,
  limitMessage = `파일은 ${maxFiles}개까지 넣을 수 있어요.`,
  onUploaded,
}: UseModelUploadsOptions = {}) {
  const [items, dispatch] = useReducer(uploadItemsReducer, []);
  // 업로드는 화면이 다시 그려진 뒤에 끝나므로 가장 최근 콜백을 부른다
  const onUploadedRef = useRef(onUploaded);
  useEffect(() => {
    onUploadedRef.current = onUploaded;
  });
  // 목록 키. 화면 안에서만 쓰므로 순번이면 된다 (crypto.randomUUID는 HTTPS · localhost에서만 있음)
  const lastKey = useRef(0);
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
      // 같은 파일이 이미 올라가는 중이면 그것을 멈추고 새로 시작한다 (두 업로드가 한 행을 함께 바꾸지 않게)
      controllers.current.get(key)?.abort();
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
        .then((file) => {
          update({ status: 'done', progress: 1, fileId: file.fileId });
          onUploadedRef.current?.(file.fileId, key);
        })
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
      let room = maxFiles - items.filter((item) => !isProblem(item)).length;
      for (const file of picked) {
        lastKey.current += 1;
        const key = `upload-${lastKey.current}`;
        const problem =
          checkModelFile(file) ?? (room > 0 ? null : limitMessage);
        if (!problem) {
          room -= 1;
          files.current.set(key, { file, unit });
        }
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
    [items, limitMessage, maxFiles, start],
  );

  /** 올린 뒤의 다음 단계(품목 넣기 등)가 실패한 파일을 실패로 표시한다. 다시 시도하면 처음부터 올린다 */
  const fail = useCallback((key: string, message: string) => {
    dispatch({ type: 'update', key, patch: { status: 'failed', message } });
  }, []);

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
    fail,
  };
}
