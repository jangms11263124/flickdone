'use client';

import { useEffect, useRef, useState } from 'react';
import { isApiError } from '@/lib/api';
import { uploadFile } from '@/features/files/utils/upload-model-file';
import {
  checkSpecFile,
  specErrorMessage,
  type AttachedSpec,
} from '../utils/spec-file';

type Options = {
  /** 견적에 붙은 사양서 (견적 응답의 specFile. 견적을 불러오기 전이면 null) */
  spec: AttachedSpec | null;
  /** 사양서를 붙이거나(파일 ID) 뺀다(null). 응답의 specFile로 spec을 맞추고, 실패하면 던진다 (useDraftQuote.setSpecFile) */
  setSpecFile: (specFileId: string | null) => Promise<void>;
  /** AI가 그 사양서를 읽었다고 spec을 맞춘다 (useDraftQuote.markSpecInterpreted) */
  markSpecInterpreted: (fileId: string) => void;
};

/**
 * 02 사양서 첨부 (F1-04, docs/screens.md 5장 63번).
 * PDF · PNG · JPG 한 개를 올려(SPEC_DOC) 견적에 붙이고, 빼면 서버가 지운다. 견적에는 하나만 붙어 새로 붙이려면 먼저 뺀다.
 * 붙은 사양서와 AI가 읽었는지(interpreted)는 견적 응답의 specFile로 알아, 새 탭 · 다른 기기에서도 같다.
 * 읽지 않은 채 견적을 받으면 운영자가 확인한다 (docs/api.md 5장 접수용 형식 specFile)
 */
export function useSpecAttachment({
  spec,
  setSpecFile,
  markSpecInterpreted,
}: Options) {
  const [upload, setUpload] = useState<{
    name: string;
    progress: number;
  } | null>(null);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);

  // 화면을 떠나면 올리던 사양서를 멈춘다 (붙이지 않은 사양서는 서버가 24시간 뒤 지운다)
  useEffect(() => () => controller.current?.abort(), []);

  /** 사양서를 올려 붙인다. 붙였으면 true */
  const attach = async (file: File) => {
    if (upload || removing || spec) return false;
    const problem = checkSpecFile(file);
    setError(problem);
    if (problem) return false;
    const abort = new AbortController();
    controller.current = abort;
    setUpload({ name: file.name, progress: 0 });
    // 올리기와 견적에 붙이기는 같은 오류 코드(400 VALIDATION_FAILED)가 뜻이 달라 단계를 나눠 알린다
    let stage: 'upload' | 'attach' = 'upload';
    try {
      const uploaded = await uploadFile(
        file,
        { kind: 'SPEC_DOC', unit: 'MM' },
        {
          signal: abort.signal,
          onProgress: (progress) =>
            setUpload((prev) => prev && { ...prev, progress }),
        },
      );
      setUpload((prev) => prev && { ...prev, progress: 1 });
      stage = 'attach';
      await setSpecFile(uploaded.fileId);
      return true;
    } catch (error_) {
      if (!abort.signal.aborted && !isApiError(error_, 'QUOTE_NOT_EDITABLE')) {
        setError(specErrorMessage(error_, stage));
      }
      return false;
    } finally {
      if (controller.current === abort) controller.current = null;
      // 떠난 화면은 Activity로 숨겨 상태가 남는다. 멈춘 올리기도 비워야 돌아왔을 때 올리는 중에 갇히지 않는다
      setUpload(null);
    }
  };

  const remove = async () => {
    if (!spec || upload || removing) return;
    setError(null);
    setRemoving(true);
    try {
      await setSpecFile(null);
    } catch (error_) {
      if (!isApiError(error_, 'QUOTE_NOT_EDITABLE')) {
        setError('사양서를 빼지 못했어요. 다시 시도해주세요.');
      }
    } finally {
      setRemoving(false);
    }
  };

  /**
   * 해석 결과를 받으면 그때 붙어 있던 사양서를 AI가 읽은 것으로 맞춘다 (해석 중에는 첨부를 잠근다).
   * 서버 판정(specFile.interpreted)과 같게, 사양서를 읽지 못했거나(specUnreviewed) AI 호출이 실패했거나(manualInputRequired)
   * 그사이 판이 바뀌었거나(stale) 회차 한도로 부르지 않은 응답은 읽은 것으로 치지 않는다 (안내 · 예시 칩이 남아 다시 보낼 수 있다)
   */
  const markRead = (result: {
    manualInputRequired: boolean;
    specUnreviewed: boolean;
    stale?: boolean;
    roundLimitReached?: boolean;
  }) => {
    if (
      result.manualInputRequired ||
      result.specUnreviewed ||
      result.stale ||
      result.roundLimitReached
    )
      return;
    if (spec) markSpecInterpreted(spec.fileId);
  };

  // AI가 아직 읽지 않은 사양서: 붙인 뒤 이 사양서로 성공한 해석이 없다
  const unread = spec !== null && !spec.interpreted;

  return {
    spec,
    /** 올리는 중 (progress 1이면 견적에 붙이는 중) */
    upload,
    removing,
    /** 올리기 · 붙이기 · 빼기 중이면 다른 저장 · 해석 · 견적 받기를 기다린다 */
    busy: upload !== null || removing,
    error,
    unread,
    attach,
    remove,
    markRead,
  };
}

export type SpecAttachment = ReturnType<typeof useSpecAttachment>;
