'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { UnitField } from '@/features/files/components/unit-field';
import {
  fetchFile,
  fetchFileDownloadUrl,
  type FileDetails,
} from '@/features/files/api/files-api';
import type { LengthUnit } from '@/features/files/utils/model-file';
import { uploadModelFile } from '@/features/files/utils/upload-model-file';
import { isApiError } from '@/lib/api';
import { setUploadUnit } from '@/features/files/stores/upload-unit-store';

export function FileUnitField({
  fileId,
  disabled,
  onReplace,
  onPendingChange,
}: Readonly<{
  fileId: string;
  disabled: boolean;
  onReplace: (fileId: string) => Promise<void>;
  onPendingChange: (pending: boolean) => void;
}>) {
  const [file, setFile] = useState<FileDetails | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [pendingUnit, setPendingUnit] = useState<LengthUnit | null>(null);
  const pending = pendingUnit !== null;
  const [error, setError] = useState<string | null>(null);
  const changing = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void fetchFile(fileId, controller.signal)
      .then((loaded) => {
        if (!controller.signal.aborted) setFile(loaded);
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoadFailed(true);
      });
    return () => controller.abort();
  }, [fileId, attempt]);
  useEffect(
    () => () => {
      changing.current?.abort();
      onPendingChange(false);
    },
    [onPendingChange],
  );

  const changeUnit = async (unit: LengthUnit) => {
    if (!file || file.unit === unit || changing.current) return;
    const controller = new AbortController();
    changing.current = controller;
    setPendingUnit(unit);
    onPendingChange(true);
    setError(null);
    try {
      const { url } = await fetchFileDownloadUrl(fileId, controller.signal);
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) throw new Error('SOURCE_DOWNLOAD_FAILED');
      if (controller.signal.aborted) return;
      const source = new File(
        [await response.blob()],
        file.fileName ?? `model.${file.format.toLowerCase()}`,
      );
      const uploaded = await uploadModelFile(source, unit, {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      await onReplace(uploaded.fileId);
      setUploadUnit(unit);
    } catch (caught) {
      if (!controller.signal.aborted)
        setError(
          isApiError(caught, 'QUOTE_NOT_EDITABLE')
            ? '이미 확정한 견적이에요. 현재 견적을 확인해주세요.'
            : '파일 단위를 바꾸지 못했어요. 기존 파일은 유지했어요. 다시 시도해주세요.',
        );
    } finally {
      changing.current = null;
      if (!controller.signal.aborted) setPendingUnit(null);
      onPendingChange(false);
    }
  };
  return (
    <div className="grid gap-1">
      <UnitField
        label="길이 단위"
        value={pendingUnit ?? file?.unit ?? 'MM'}
        onValueChange={(unit) => void changeUnit(unit)}
        disabled={disabled || !file || pending}
        className="gap-3"
      />
      {(file?.sizeBytes ?? 0) >= 20 * 1024 * 1024 && (
        <p className="text-caption text-muted-foreground">
          원본 파일을 다시 내려받아 올리므로 단위를 바꾸는 데 시간이 걸릴 수
          있어요.
        </p>
      )}
      {pending && (
        <p role="status" className="text-caption text-muted-foreground">
          원본 파일을 내려받아 다시 올리고 있어요
        </p>
      )}
      {error && (
        <p role="alert" className="text-caption text-danger">
          {error}
        </p>
      )}
      {loadFailed && (
        <div role="alert">
          <p className="text-caption text-danger">
            파일 단위를 불러오지 못했어요.
          </p>
          <Button
            size="sm"
            disabled={disabled}
            onClick={() => {
              setLoadFailed(false);
              setAttempt((value) => value + 1);
            }}
          >
            다시 불러오기
          </Button>
        </div>
      )}
    </div>
  );
}
