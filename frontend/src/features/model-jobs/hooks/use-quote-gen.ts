'use client';

import { useEffect, useRef, useState } from 'react';
import { acceptModelJob } from '../api/model-jobs-api';
import type { MadeModel } from '../utils/gen-limit';
import {
  NEW_QUOTE_SCOPE,
  genRecord,
  readGenRecord,
  restoreGen,
  writeGenRecord,
  type GenRecord,
  type GenRestore,
} from '../utils/gen-session';
import { genChipName } from '../utils/gen-status';
import { acceptErrorMessage } from '../utils/job-messages';
import type { ModelVersion } from '../utils/model-versions';
import { namedResultFileName, resultFileName } from '../utils/result-file-name';
import { useTextToModel } from './use-text-to-model';

/**
 * 이 탭에 적어 둔 첫 화면의 말로 만들기를 되살린다 (작업에 견적 번호가 없어 FE가 기억한다, docs/screens.md 4장).
 * 적어 둔 것이 없으면 바로 ready, 있으면 작업들을 다시 읽은 뒤 ready. 처음 그릴 때 한 번만 읽는다
 */
export function useGenRestore(scope: string = NEW_QUOTE_SCOPE): {
  ready: boolean;
  value?: GenRestore;
} {
  const [record] = useState(() => readGenRecord(scope));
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
 * 02 모델 준비(첫 화면)의 말로 만들기 (S15P31D110-236, 4차 QA 4번): 흐름(useTextToModel)과 '이 모양으로 진행'을 묶고,
 * 다 만든 모양과 따라가는 작업을 이 탭에 적어 새로고침해도 이어 본다.
 * 견적은 아직 없다: '이 모양으로 진행'은 결과를 내 모델 파일로 등록만 하고(accept → fileId) onAccepted로 넘긴다.
 * 견적에 넣는 일은 '제작 조건 고르기'에서 올린 파일과 함께 견적을 만들 때 한다.
 * accept는 두 번 불러도 같은 fileId라 누를 때마다 부른다. 등록 이름은 모델 칩과 같은 한국어 이름이다(resultFileName, QA A-10).
 * 고객이 칩 이름을 바꿨으면(customName, 4차 QA 8번) 그 이름으로 등록한다
 */
export function useStartGen({
  restore,
  customName = null,
  onAccepted,
}: {
  restore?: GenRestore;
  customName?: string | null;
  onAccepted: (made: MadeModel, version: ModelVersion) => void;
}) {
  const flow = useTextToModel({ restore });
  const [accepting, setAccepting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 같은 틱에 두 번 불려도 한 번만 보낸다
  const busy = useRef(false);

  // 바뀔 때마다 적는다. 같은 내용이면 다시 적지 않는다
  const serialized = JSON.stringify(
    genRecord(flow.versions, flow.selected, flow.jobEntry),
  );
  // 잠깐 못 읽은 작업이 있으면 고객이 바꾸기 전까지 적어 둔 것을 그대로 둔다(다음에 다시 읽는다)
  const [restored] = useState(serialized);
  const keep = restore?.incomplete === true && serialized === restored;
  useEffect(() => {
    if (keep) return;
    writeGenRecord(NEW_QUOTE_SCOPE, JSON.parse(serialized) as GenRecord | null);
  }, [serialized, keep]);

  const proceed = async (jobId: string): Promise<boolean> => {
    const version = flow.versions.find((v) => v.job.jobId === jobId);
    if (busy.current || !version) return false;
    busy.current = true;
    setAccepting(true);
    setError(null);
    const fileName = customName
      ? namedResultFileName(customName)
      : resultFileName(flow.versions, jobId);
    const name = fileName ?? genChipName(flow.state, flow.versions);
    let fileId: string | null = null;
    try {
      ({ fileId } = await acceptModelJob(jobId, fileName));
    } catch (error_) {
      setError(acceptErrorMessage(error_, 'accept'));
    } finally {
      busy.current = false;
      setAccepting(false);
    }
    if (fileId === null) return false;
    // 확정한 모양은 이제 파일 칩이다. 말로 만들기는 비운다(1개 제한은 확정한 모델로 센다)
    flow.reset();
    onAccepted({ fileId, jobId, name }, version);
    return true;
  };

  return {
    flow,
    accept: {
      proceed,
      accepting,
      /** 등록 실패 문구 */
      error,
    },
  };
}

export type StartGen = ReturnType<typeof useStartGen>;
