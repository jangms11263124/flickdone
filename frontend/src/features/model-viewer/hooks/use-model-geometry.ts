'use client';

import { useEffect, useRef, useState } from 'react';
import type { PreviewGeometry } from '../utils/parse-model';
import type { ModelLoadFailure, ViewerModel } from '../types';

type Loaded = {
  preview: PreviewGeometry | null;
  error: ModelLoadFailure | null;
};

/** 한 번의 모델 로딩 수명. 호출 컴포넌트는 모델 식별자·URL·재시도가 바뀌면 key로 재생성합니다. */
export function useModelGeometry(
  model: ViewerModel,
  onLoadError?: (key: string, reason: ModelLoadFailure) => void,
) {
  const [loaded, setLoaded] = useState<Loaded>({ preview: null, error: null });
  const errorCallback = useRef(onLoadError);
  useEffect(() => {
    errorCallback.current = onLoadError;
  }, [onLoadError]);

  useEffect(() => {
    if (!model.url) return;
    const controller = new AbortController();
    let owned: PreviewGeometry | null = null;
    async function load() {
      try {
        const [response, { parseModel }] = await Promise.all([
          fetch(model.url!, { signal: controller.signal, credentials: 'omit' }),
          import('../utils/parse-model'),
        ]);
        if (!response.ok)
          throw new Error(
            response.status === 401 || response.status === 403
              ? 'URL_REJECTED'
              : 'DOWNLOAD_FAILED',
          );
        const buffer = await response.arrayBuffer();
        if (controller.signal.aborted) return;
        const preview = await parseModel(buffer, model.format).catch(
          (error: unknown) => {
            throw new Error(
              error instanceof Error && error.message === 'MODEL_TOO_COMPLEX'
                ? 'MODEL_TOO_COMPLEX'
                : 'INVALID_MODEL',
            );
          },
        );
        if (controller.signal.aborted) {
          preview.geometry.dispose();
          return;
        }
        owned = preview;
        setLoaded({ preview, error: null });
      } catch (error) {
        if (controller.signal.aborted) return;
        const reason: ModelLoadFailure =
          error instanceof Error &&
          (error.message === 'URL_REJECTED' ||
            error.message === 'MODEL_TOO_COMPLEX' ||
            error.message === 'INVALID_MODEL')
            ? error.message
            : 'DOWNLOAD_FAILED';
        setLoaded({ preview: null, error: reason });
        errorCallback.current?.(model.key, reason);
      }
    }
    void load();
    return () => {
      controller.abort();
      owned?.geometry.dispose();
    };
  }, [model.key, model.url, model.format]);

  return loaded;
}
