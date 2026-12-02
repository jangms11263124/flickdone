'use client';

import { useEffect, useState } from 'react';
import {
  fetchFinishes,
  fetchMaterials,
  type Finish,
  type Material,
} from '../api/catalog-api';

export type Catalog = { materials: Material[]; finishes: Finish[] };

export type CatalogState = {
  /** 불러오기 전 · 실패하면 null */
  catalog: Catalog | null;
  error: boolean;
  retry: () => void;
};

/** 고를 수 있는 재질 · 후처리 목록 (GET /materials · /finishes). 실패하면 retry로 다시 부른다 */
export function useCatalog(): CatalogState {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      fetchMaterials(controller.signal),
      fetchFinishes(controller.signal),
    ])
      .then(([materials, finishes]) => setCatalog({ materials, finishes }))
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, [attempt]);

  return {
    catalog,
    error,
    retry: () => {
      setError(false);
      setAttempt((count) => count + 1);
    },
  };
}
