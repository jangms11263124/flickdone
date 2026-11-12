'use client';

import { useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import type {
  ModelJobCreate,
  ModelJobFailure,
  ModelJobOperation,
} from '../api/model-jobs-api';
import { typicalDuration } from '../utils/job-progress';
import {
  PRECISE_RANGE,
  failedPlaces,
  fieldKey,
  preciseBody,
  preciseDraft,
  preciseErrors,
  preciseInputs,
  type PreciseDraft,
  type PreciseField,
} from '../utils/precise-draft';
import { KEYRING_HOLE_PLACE, opLabel } from '../utils/precise-ops';
import { MmInput, ValueRow } from './value-row';

/** 칸 옆에 덧붙이는 고정 값: 끝까지 뚫는 구멍, 비율을 지키는 크기 맞춤, 자리를 서버가 정하는 키링 구멍 */
function fixedNote(op: ModelJobOperation): string | null {
  if (op.op === 'HOLE' && op.through) return '끝까지';
  if (op.op === 'KEYRING_HOLE') return KEYRING_HOLE_PLACE;
  if (op.op === 'RESIZE') {
    return op.keepProportions === false ? '이 방향만' : '비율 유지';
  }
  return null;
}

/**
 * 정밀 편집 수치 고치기 (S15P31D110-235, 와이어프레임에 없음). 올린 파일 고치기는 확인 카드 없이 바로 접수하므로,
 * 치수 때문에 실패했거나('수치 고치기') 접수가 안 됐을 때 이 카드에서 크기 · 구멍 · 고리 치수만 고쳐 다시 보낸다.
 * - 연산마다 한 줄: "구멍 · 윗면 가운데 · 지름 [5] mm · 깊이 [3] mm". 위치 · 끝까지 뚫기는 바꾸지 않는다(입력창에 새로 적는다)
 * - 실패가 가리킨 칸(details.fields) · 연산(operationIndex)은 처음부터 이유를 보이고, 고치면 지운다
 * - 모양은 확인 카드(GenConfirm)와 같다. 꽉 찬 파랑은 '이대로 고치기' 하나
 * 다른 작업에서 돌아오면 key를 바꿔(그 작업 번호) 새 값으로 연다
 */
export function PreciseValues({
  operations,
  failure,
  sourceName,
  interpretationId,
  onConfirm,
  submitting,
  error,
  disabled = false,
}: Readonly<{
  /** 고칠 연산. 실패한 작업의 계획(useTextToModel confirm 단계 from), 없으면 해석의 계획 */
  operations: readonly ModelJobOperation[];
  /** 돌아온 작업의 실패. 가리킨 칸에 이유를 보인다 */
  failure?: ModelJobFailure | null;
  /** 고치는 원본 이름. 올린 파일이면 "bracket_v3.stl", 그 수정을 고치면 "bracket_v3.stl · 수정 2" */
  sourceName?: string;
  interpretationId?: string;
  /** 접수 본문. 고치는 원본은 흐름(useTextToModel.confirm)이 붙인다 */
  onConfirm: (body: ModelJobCreate) => void;
  submitting: boolean;
  /** 접수 실패 문구 */
  error: string | null;
  disabled?: boolean;
}>) {
  const titleId = useId();
  const [draft, setDraft] = useState<PreciseDraft>(() =>
    preciseDraft(operations),
  );
  const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set());
  // 고친 칸은 실패가 가리킨 이유를 지운다
  const [changed, setChanged] = useState<ReadonlySet<string>>(() => new Set());
  const inputs = useRef<Record<string, HTMLInputElement | null>>({});
  const errors = preciseErrors(draft, operations);
  const failed = failedPlaces(failure, operations);
  const locked = disabled || submitting;

  const fieldError = (key: string) =>
    (touched.has(key) ? errors[key] : undefined) ??
    (changed.has(key) ? undefined : failed.fields[key]);
  const errorId = (key: string) => `${titleId}-${key.replace('.', '-')}-error`;

  const setValue = (index: number, field: PreciseField, text: string) => {
    const key = fieldKey(index, field);
    setDraft((prev) =>
      prev.map((values, at) =>
        at === index ? { ...values, [field]: text } : values,
      ),
    );
    setChanged((prev) => (prev.has(key) ? prev : new Set(prev).add(key)));
  };
  const touch = (key: string) =>
    setTouched((prev) => (prev.has(key) ? prev : new Set(prev).add(key)));

  const submit = () => {
    const invalid = Object.keys(errors);
    if (invalid.length > 0) {
      setTouched(new Set(invalid));
      inputs.current[invalid[0]]?.focus();
      return;
    }
    onConfirm(preciseBody(operations, draft, interpretationId));
  };

  return (
    <section
      aria-labelledby={titleId}
      className="grid gap-4 rounded-card border border-border bg-card p-4"
    >
      <h3 id={titleId} className="text-title font-semibold">
        이렇게 고칠게요
      </h3>
      {sourceName && (
        <p className="truncate text-caption text-muted-foreground">
          원본 · {sourceName}
        </p>
      )}
      {operations.map((op, index) => {
        const fields = preciseInputs(op);
        const rowKey = `${titleId}-op-${index}`;
        const rowError =
          failed.operations[index] !== undefined &&
          !fields.some(({ key }) => changed.has(fieldKey(index, key)))
            ? [{ id: `${rowKey}-error`, message: failed.operations[index] }]
            : [];
        const fieldErrors = fields.flatMap(({ key }) => {
          const message = fieldError(fieldKey(index, key));
          return message
            ? [{ id: errorId(fieldKey(index, key)), message }]
            : [];
        });
        const note = fixedNote(op);
        return (
          <ValueRow
            key={`${index}-${op.op}`}
            label={opLabel(op)}
            errors={[...fieldErrors, ...rowError]}
          >
            {fields.map(({ key, prefix, label }) => {
              const name = fieldKey(index, key);
              return (
                <MmInput
                  key={key}
                  ref={(node) => {
                    inputs.current[name] = node;
                  }}
                  value={draft[index]?.[key] ?? ''}
                  label={label}
                  prefix={prefix}
                  range={PRECISE_RANGE[key]}
                  errorId={fieldError(name) ? errorId(name) : undefined}
                  onChange={(text) => setValue(index, key, text)}
                  onBlur={() => touch(name)}
                  disabled={locked}
                />
              );
            })}
            {note && (
              <span className="text-label text-muted-foreground">{note}</span>
            )}
          </ValueRow>
        );
      })}
      {failed.general.length > 0 && changed.size === 0 && (
        <ul className="grid gap-1 text-caption text-danger">
          {failed.general.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      )}
      <p className="text-label text-muted-foreground">
        위치를 바꾸려면 입력창에 적어주세요.
      </p>
      {error && (
        <p role="alert" className="text-label text-danger">
          <Sentences text={error} />
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          onClick={submit}
          loading={submitting}
          loadingText="보내는 중"
          disabled={disabled}
        >
          이대로 고치기 · {typicalDuration('PRECISE_EDIT')}
        </Button>
      </div>
    </section>
  );
}
