'use client';

import { useEffect, useState } from 'react';
import { fetchAdminExhibits, type AdminExhibit } from '../api/exhibits-api';

export type ExhibitListState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; items: AdminExhibit[] };

/** 운영 작품 목록. reload로 다시 부르고, 앞 요청의 늦은 응답은 버린다 */
export function useExhibitList() {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    attempt: number;
    state: ExhibitListState;
  }>();

  useEffect(() => {
    const controller = new AbortController();
    fetchAdminExhibits(controller.signal).then(
      ({ items }) => {
        if (!controller.signal.aborted)
          setResult({ attempt, state: { status: 'ready', items } });
      },
      () => {
        if (!controller.signal.aborted)
          setResult({ attempt, state: { status: 'error' } });
      },
    );
    return () => controller.abort();
  }, [attempt]);

  const state: ExhibitListState =
    result?.attempt === attempt ? result.state : { status: 'loading' };
  return { state, reload: () => setAttempt((value) => value + 1) };
}
