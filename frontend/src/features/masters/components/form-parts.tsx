'use client';

import type { ReactNode } from 'react';
import { CircleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Textarea } from '@/components/ui/textarea';
import { NOTE_MAX } from '../utils/number-input';
import { SAVE_FAILURE_MESSAGE, type SaveFailure } from '../utils/save-error';

/** 입력 칸 여러 개를 한 묶음으로 둔다(레이어 두께 줄, 허용 후공정). 오류는 묶음 아래에 보인다 */
export function GroupFieldset({
  legend,
  description,
  error,
  errorId,
  children,
}: Readonly<{
  legend: string;
  description?: string;
  error?: string;
  errorId: string;
  children: ReactNode;
}>) {
  return (
    <fieldset
      aria-describedby={error ? errorId : undefined}
      className="grid min-w-0 gap-2"
    >
      <legend className="mb-1 text-label font-semibold">{legend}</legend>
      {description && (
        <p className="text-label text-muted-foreground">{description}</p>
      )}
      {children}
      {error && (
        <p
          id={errorId}
          className="flex items-start gap-1.5 text-label text-danger"
        >
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}
    </fieldset>
  );
}

/** 저장 때 남기는 변경 사유(선택). 정책 버전 이력에 같이 남는다 */
export function ChangeNoteField({
  value,
  error,
  onChange,
}: Readonly<{
  value: string;
  error?: string;
  onChange: (value: string) => void;
}>) {
  return (
    <Field
      label="변경 사유 (선택)"
      description="정책 버전 이력에 남아요. 나중에 왜 바꿨는지 알 수 있게 적어주세요."
      error={error}
    >
      <Textarea
        name="changeNote"
        value={value}
        rows={2}
        maxLength={NOTE_MAX + 100}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}

/** 편집 중인 변경 상태. 바뀐 칸이 없으면 저장할 필요가 없다는 것도 알려 준다 */
export function ChangeSummary({
  labels,
}: Readonly<{ labels: readonly string[] }>) {
  return (
    <p
      role="status"
      className="rounded-field bg-secondary px-3.5 py-2.5 text-label text-muted-foreground"
    >
      {labels.length === 0
        ? '아직 바꾼 내용이 없어요.'
        : `바꾼 항목 ${labels.length}개: ${labels.join(', ')}`}
    </p>
  );
}

/**
 * 저장 실패 안내. 입력 칸에 붙인 오류는 칸 옆에 보이므로 여기엔 칸에 붙일 수 없는 사유만 적는다.
 * 버전 충돌이면 최신 정책을 다시 불러오는 버튼을 함께 둔다.
 */
export function SaveFailureAlert({
  failure,
  general,
  onReload,
}: Readonly<{
  failure: SaveFailure | null;
  general: readonly string[];
  onReload: () => void;
}>) {
  if (!failure) return null;
  return (
    <div
      role="alert"
      className="grid justify-items-start gap-3 rounded-field bg-danger-bg px-3.5 py-3 text-label text-danger"
    >
      {failure.kind === 'validation' ? (
        <>
          <p>저장할 수 없는 내용이 있어요. 표시된 항목을 확인해주세요.</p>
          {general.length > 0 && (
            <ul className="list-disc pl-5">
              {general.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <p>{SAVE_FAILURE_MESSAGE[failure.kind]}</p>
      )}
      {failure.kind === 'conflict' && (
        <Button size="sm" onClick={onReload}>
          최신 정책 다시 불러오기
        </Button>
      )}
    </div>
  );
}
