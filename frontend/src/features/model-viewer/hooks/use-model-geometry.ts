'use client';

import { useEffect, useRef, useState } from 'react';
import type { PreviewGeometry } from '../utils/parse-model';
import type { ModelLoadFailure, ViewerModel } from '../types';

type Loaded = {
  /** 이 결과를 받은 모델 key · 형식 · 주소 */
  key: string;
  format: ViewerModel['format'];
  upAxis: ViewerModel['upAxis'];
  url: string;
  preview: PreviewGeometry | null;
  error: ModelLoadFailure | null;
};

/**
 * 한 번의 모델 로딩 수명. 호출 컴포넌트는 모델 식별자·형식·재시도가 바뀌면 key로 재생성합니다.
 * 서명 주소는 몇 분마다 새로 받습니다. 같은 key·형식의 모양을 이미 그렸으면 주소만 바뀌어도 다시 받지 않습니다.
 * 실패한 뒤 새 주소가 오면 그 주소로 다시 받습니다.
 */
export function useModelGeometry(
  model: ViewerModel,
  onLoadError?: (key: string, reason: ModelLoadFailure) => void,
) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const errorCallback = useRef(onLoadError);
  useEffect(() => {
    errorCallback.current = onLoadError;
  }, [onLoadError]);

  const sameModel =
    loaded !== null &&
    loaded.key === model.key &&
    loaded.format === model.format &&
    loaded.upAxis === model.upAxis;
  const drawn = sameModel && loaded.preview !== null;

  useEffect(() => {
    if (!model.url || drawn) return;
    const url = model.url;
    const controller = new AbortController();
    async function load() {
      try {
        const [response, { parseModel }] = await Promise.all([
          fetch(url, { signal: controller.signal, credentials: 'omit' }),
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
        const parsed = model.upAxis
          ? parseModel(buffer, model.format, model.upAxis)
          : parseModel(buffer, model.format);
        const preview = await parsed.catch((error: unknown) => {
          throw new Error(
            error instanceof Error && error.message === 'MODEL_TOO_COMPLEX'
              ? 'MODEL_TOO_COMPLEX'
              : 'INVALID_MODEL',
          );
        });
        if (controller.signal.aborted) {
          preview.geometry.dispose();
          return;
        }
        setLoaded({
          key: model.key,
          format: model.format,
          upAxis: model.upAxis,
          url,
          preview,
          error: null,
        });
      } catch (error) {
        if (controller.signal.aborted) return;
        const reason: ModelLoadFailure =
          error instanceof Error &&
          (error.message === 'URL_REJECTED' ||
            error.message === 'MODEL_TOO_COMPLEX' ||
            error.message === 'INVALID_MODEL')
            ? error.message
            : 'DOWNLOAD_FAILED';
        setLoaded({
          key: model.key,
          format: model.format,
          upAxis: model.upAxis,
          url,
          preview: null,
          error: reason,
        });
        errorCallback.current?.(model.key, reason);
      }
    }
    void load();
    return () => controller.abort();
  }, [model.key, model.url, model.format, model.upAxis, drawn]);

  // 그린 모양은 다른 모양으로 바뀌거나 뷰어가 사라질 때 GPU 자원을 돌려줍니다.
  const geometry = loaded?.preview?.geometry;
  useEffect(() => () => geometry?.dispose(), [geometry]);

  return {
    preview: sameModel ? loaded.preview : null,
    // 실패한 주소 대신 새 주소를 받았으면 다시 받는 동안 불러오는 중으로 보입니다.
    error: sameModel && loaded.url === model.url ? loaded.error : null,
  };
}
