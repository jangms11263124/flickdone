'use client';

import { useEffect, useRef, useState } from 'react';
import { isApiError } from '@/lib/api';
import { uploadFile } from '@/features/files/utils/upload-model-file';
import {
  checkSpecFile,
  readAttachedSpec,
  specErrorMessage,
  writeAttachedSpec,
  type AttachedSpec,
} from '../utils/spec-file';

type Options = {
  /** 사양서를 붙이거나(파일 ID) 뺀다(null). 실패하면 던진다 (useDraftQuote.setSpecFile) */
  setSpecFile: (specFileId: string | null) => Promise<void>;
};

/**
 * 02 사양서 첨부 (F1-04, docs/screens.md 5장 63번).
 * PDF · PNG · JPG 한 개를 올려(SPEC_DOC) 견적에 붙이고, 빼면 서버가 지운다. 견적에는 하나만 붙어 새로 붙이려면 먼저 뺀다.
 * 견적 조회 응답에 붙은 사양서가 없어, 붙인 사양서는 이 탭에 적어 두고 새로고침 때 이름을 되살린다.
 * AI가 이 화면에서 붙인 사양서를 읽었는지(read)는 해석 결과로 안다. 읽지 않은 채 견적을 받으면 운영자가 확인한다
 */
export function useSpecAttachment(quoteNo: string, { setSpecFile }: Options) {
  // 견적을 불러오기 전에는 이 칸을 그리지 않아, 첫 렌더에서 저장소를 읽어도 서버 화면과 어긋나지 않는다
  const [spec, setSpec] = useState<AttachedSpec | null>(() =>
    readAttachedSpec(quoteNo),
  );
  const [upload, setUpload] = useState<{
    name: string;
    progress: number;
  } | null>(null);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);

  // 화면을 떠나면 올리던 사양서를 멈춘다 (붙이지 않은 사양서는 서버가 24시간 뒤 지운다)
  useEffect(() => () => controller.current?.abort(), []);

  const save = (next: AttachedSpec | null) => {
    setSpec(next);
    writeAttachedSpec(quoteNo, next);
  };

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
      save({ fileId: uploaded.fileId, name: file.name, read: false });
      return true;
    } catch (caught) {
      if (!abort.signal.aborted && !isApiError(caught, 'QUOTE_NOT_EDITABLE')) {
        setError(specErrorMessage(caught, stage));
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
      save(null);
    } catch (caught) {
      if (!isApiError(caught, 'QUOTE_NOT_EDITABLE')) {
        setError('사양서를 빼지 못했어요. 다시 시도해주세요.');
      }
    } finally {
      setRemoving(false);
    }
  };

  /**
   * 해석 결과를 받으면 그때 붙어 있던 사양서를 AI에게 보낸 것으로 적는다.
   * 읽지 못했으면(specUnreviewed) 대화가 따로 알리고, 다시 보내라고 하지 않는다.
   * AI 호출이 실패했거나(manualInputRequired) 그사이 판이 바뀌었거나(stale) 회차 한도라 부르지 않은 응답은
   * 사양서를 읽지 않았으므로 적지 않는다(안내 · 예시 칩이 남아 다시 보낼 수 있다)
   */
  const markRead = (result: {
    manualInputRequired: boolean;
    stale?: boolean;
    roundLimitReached?: boolean;
  }) => {
    if (result.manualInputRequired || result.stale || result.roundLimitReached)
      return;
    if (spec && !spec.read) save({ ...spec, read: true });
  };

  // AI에게 아직 보내지 않은 사양서: 붙인 뒤 해석한 적이 없다
  const unread = spec !== null && !spec.read;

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
