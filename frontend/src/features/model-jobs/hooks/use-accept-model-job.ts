'use client';

import { useRef, useState } from 'react';
import { NETWORK_ERROR, UNEXPECTED_RESPONSE, isApiError } from '@/lib/api';
import {
  addQuoteItem,
  fetchQuote,
  isDraftQuote,
} from '@/features/quotes/api/quotes-api';
import { acceptModelJob } from '../api/model-jobs-api';
import { acceptErrorMessage } from '../utils/job-messages';

/** 품목 추가 응답을 놓쳤는지: 서버에는 들어갔을 수 있다 */
function outcomeUnknown(error: unknown) {
  return (
    isApiError(error, NETWORK_ERROR) || isApiError(error, UNEXPECTED_RESPONSE)
  );
}

/**
 * '이 모양으로 진행' (BE 화면 흐름 문서 ⑦): 결과를 내 MODEL 파일로 등록하고(accept → fileId) 견적 품목으로 넣은 뒤
 * onAdded로 제작 조건으로 보낸다. 02 화면은 onAdded에서 견적을 다시 읽고 제작 조건 탭을 연다(S15P31D110-236).
 * - 견적은 늘 있다: 파일 없이 /quote/new에서 시작해도 '이대로 만들기' 때 빈 견적(POST /quotes, 품목 0개)을 만들고
 *   /quotes/{quoteNo}/edit로 넘어가 거기서 결과를 받는다(-236). 그래서 여기서는 견적을 새로 만들지 않는다
 * - accept는 두 번 불러도 같은 fileId라 누를 때마다 부른다. fileName은 등록할 이름(resultFileName, QA A-10)이고
 *   없으면 서버가 정한다. 이미 등록한 결과는 서버가 이름을 바꾸지 않는다
 * - 이미 넣었거나 추가 응답을 놓친 파일은 견적을 먼저 읽어 들어 있으면 다시 넣지 않는다.
 *   고객이 그 품목을 지운 뒤 다시 누르면 다시 넣는다
 */
export function useAcceptModelJob({
  quoteNo,
  onAdded,
}: {
  quoteNo: string;
  onAdded: (fileId: string) => void;
}) {
  const [accepting, setAccepting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 견적에 넣었거나 넣었을 수 있는 파일. 다음에는 견적을 먼저 읽는다
  const maybeAdded = useRef(new Set<string>());
  // 같은 틱에 두 번 불려도 한 번만 보낸다
  const busy = useRef(false);

  const alreadyAdded = async (fileId: string) => {
    const quote = await fetchQuote(quoteNo);
    return (
      isDraftQuote(quote) &&
      quote.items.some((item) => item.file.fileId === fileId)
    );
  };

  const proceed = async (
    jobId: string,
    fileName?: string,
  ): Promise<boolean> => {
    if (busy.current) return false;
    busy.current = true;
    setAccepting(true);
    setError(null);
    let fileId: string | null = null;
    let step: 'accept' | 'add' = 'accept';
    try {
      ({ fileId } = await acceptModelJob(jobId, fileName));
      step = 'add';
      if (!(maybeAdded.current.has(fileId) && (await alreadyAdded(fileId)))) {
        await addQuoteItem(quoteNo, fileId);
      }
      maybeAdded.current.add(fileId);
    } catch (caught) {
      if (fileId && outcomeUnknown(caught)) maybeAdded.current.add(fileId);
      setError(acceptErrorMessage(caught, step));
      fileId = null;
    } finally {
      busy.current = false;
      setAccepting(false);
    }
    if (fileId === null) return false;
    // 제작 조건으로 보내는 일은 등록 실패 문구와 섞이지 않게 밖에서 부른다
    onAdded(fileId);
    return true;
  };

  return {
    proceed,
    accepting,
    /** 등록 · 품목 추가 실패 문구 */
    error,
  };
}

export type AcceptModelJob = ReturnType<typeof useAcceptModelJob>;
