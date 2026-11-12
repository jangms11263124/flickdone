'use client';

import { useEffect, useState } from 'react';
import {
  genRecord,
  readGenRecord,
  restoreGen,
  writeGenRecord,
  type GenRecord,
  type GenRestore,
} from '../utils/gen-session';
import { resultFileName } from '../utils/result-file-name';
import { useAcceptModelJob } from './use-accept-model-job';
import { useTextToModel } from './use-text-to-model';

/**
 * 이 탭에 적어 둔 견적의 말로 만들기를 되살린다 (작업에 견적 번호가 없어 FE가 기억한다, docs/screens.md 4장).
 * 적어 둔 것이 없으면 바로 ready, 있으면 작업들을 다시 읽은 뒤 ready. 처음 그릴 때 한 번만 읽는다
 */
export function useGenRestore(quoteNo: string): {
  ready: boolean;
  value?: GenRestore;
} {
  const [record] = useState(() => readGenRecord(quoteNo));
  const [restored, setRestored] = useState<GenRestore | null>(null);
  useEffect(() => {
    if (!record) return;
    let live = true;
    void restoreGen(record).then((value) => {
      if (live) setRestored(value);
    });
    return () => {
      live = false;
    };
  }, [record]);
  if (!record) return { ready: true };
  return restored ? { ready: true, value: restored } : { ready: false };
}

/**
 * 02 제작 조건 화면의 말로 만들기 (S15P31D110-236): 흐름(useTextToModel) · '이 모양으로 진행'(useAcceptModelJob)을 묶고,
 * 다 만든 모양과 따라가는 작업을 이 탭에 적어 새로고침해도 이어 본다.
 * 견적에 넣으면(onAdded) 말로 만들기를 비운다 — 그 모양은 이제 파일 칩이다
 */
export function useQuoteGen({
  quoteNo,
  restore,
  onAdded,
}: {
  quoteNo: string;
  restore?: GenRestore;
  onAdded: (fileId: string) => void;
}) {
  const flow = useTextToModel({ restore });
  const accept = useAcceptModelJob({
    quoteNo,
    onAdded: (fileId) => {
      flow.reset();
      onAdded(fileId);
    },
  });

  // 바뀔 때마다 적는다. 같은 내용이면 다시 적지 않는다
  const serialized = JSON.stringify(
    genRecord(flow.versions, flow.selected, flow.jobEntry),
  );
  // 잠깐 못 읽은 작업이 있으면 고객이 바꾸기 전까지 적어 둔 것을 그대로 둔다(다음에 다시 읽는다)
  const [restored] = useState(serialized);
  const keep = restore?.incomplete === true && serialized === restored;
  useEffect(() => {
    if (keep) return;
    writeGenRecord(quoteNo, JSON.parse(serialized) as GenRecord | null);
  }, [quoteNo, serialized, keep]);

  return {
    flow,
    accept: {
      ...accept,
      // 모델 칩과 같은 한국어 이름으로 등록한다 (QA A-10)
      proceed: (jobId: string) =>
        accept.proceed(jobId, resultFileName(flow.versions, jobId)),
    },
  };
}

export type QuoteGen = ReturnType<typeof useQuoteGen>;
