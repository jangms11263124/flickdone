'use client';

import { useRef, useState } from 'react';
import { acceptModelJob } from '../api/model-jobs-api';
import { replaceQuoteItemFile } from '@/features/quotes/api/quotes-api';
import { acceptErrorMessage } from '../utils/job-messages';

/**
 * '견적에 수정 N 쓰기' (와이어프레임 EditUploaded): 고친 결과를 내 MODEL 파일로 등록하고(accept → fileId, 계약 8장 제안)
 * 견적 품목의 파일을 그 파일로 바꾼다(BE 요청 제안 PUT /quotes/{quoteNo}/items/{itemNo}/file). 품목 번호 · 조건은 그대로고
 * 서버가 다시 분석 · 계산한다. 원본 파일은 지우지 않는다.
 * 품목 파일 바꾸기 API가 아직 없어 화면은 '준비 중'으로 두고 onUse를 잇지 않는다(docs/screens.md 4장, S15P31D110-236).
 * - accept는 두 번 불러도 같은 fileId, 파일 바꾸기도 같은 파일이면 결과가 같아 누를 때마다 부른다
 * - applied: 견적에 쓴 작업. 결과 카드가 버튼 대신 "견적에 수정 N을 썼어요"를 보인다
 */
export function useApplyEdit({
  quoteNo,
  itemNo,
  onApplied,
}: {
  quoteNo: string;
  itemNo: number;
  /** 바꾼 뒤 견적을 다시 읽는다 (02 화면) */
  onApplied: (fileId: string) => void;
}) {
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [applied, setApplied] = useState<string | null>(null);
  // 같은 틱에 두 번 불려도 한 번만 보낸다
  const busy = useRef(false);

  const apply = async (jobId: string): Promise<boolean> => {
    if (busy.current) return false;
    busy.current = true;
    setApplying(true);
    setError(null);
    let fileId: string | null = null;
    let step: 'accept' | 'replace' = 'accept';
    try {
      ({ fileId } = await acceptModelJob(jobId));
      step = 'replace';
      await replaceQuoteItemFile(quoteNo, itemNo, { fileId });
    } catch (caught) {
      setError(acceptErrorMessage(caught, step));
      fileId = null;
    } finally {
      busy.current = false;
      setApplying(false);
    }
    if (fileId === null) return false;
    setApplied(jobId);
    // 견적을 다시 읽는 일은 실패 문구와 섞이지 않게 밖에서 부른다
    onApplied(fileId);
    return true;
  };

  return {
    apply,
    applying,
    /** 등록 · 파일 바꾸기 실패 문구 */
    error,
    applied,
  };
}

export type ApplyEdit = ReturnType<typeof useApplyEdit>;
