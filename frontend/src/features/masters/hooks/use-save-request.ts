'use client';

import { useRef, useState } from 'react';
import type { Policy } from '../api/masters-api';
import { classifySaveError, type SaveFailure } from '../utils/save-error';

export type SaveResult =
  | { ok: true; policy: Policy }
  | { ok: false; failure: SaveFailure }
  /** 앞선 저장이 아직 끝나지 않아 보내지 않았다 */
  | { ok: false; failure: null };

/**
 * 저장 요청 하나를 실행한다. 진행 중에는 같은 요청을 다시 보내지 않고(이중 제출 방지),
 * 실패하면 이유를 분류해 `failure`에 둔다. 저장 1번 = 정책 버전 1개라 같은 저장을 두 번 보내면 안 된다.
 */
export function useSaveRequest() {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<SaveFailure | null>(null);
  const inFlight = useRef(false);

  const run = async (request: () => Promise<Policy>): Promise<SaveResult> => {
    if (inFlight.current) return { ok: false, failure: null };
    inFlight.current = true;
    setPending(true);
    setFailure(null);
    try {
      return { ok: true, policy: await request() };
    } catch (error) {
      const classified = classifySaveError(error);
      setFailure(classified);
      return { ok: false, failure: classified };
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  };

  return { pending, failure, run };
}
