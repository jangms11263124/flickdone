'use client';

import { useId, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Sentences } from '@/components/ui/sentences';
import type { ModelInterpretation } from '../api/contract';
import type { ModelJobCreate } from '../api/model-jobs-api';
import { typicalDuration } from '../utils/job-progress';
import {
  BAND_RANGE,
  HOLE_RANGE,
  SIZE_PRESETS_MM,
  SIZE_RANGE,
  createBody,
  draftErrors,
  draftSpec,
  initialDraft,
  isDraftEdited,
  isEmptyEdit,
  isGenerate,
  type DraftErrors,
  type GenDraft,
  type SpecParts,
} from '../utils/plan-draft';

// 선택지 칩: 고르면 파란 테두리 (02 AI 제안 칩 · 후처리 칩과 같은 모양)
const chipClassName =
  'inline-flex min-h-11 min-w-11 items-center justify-center rounded-button border border-input bg-background px-3.5 text-label tabular-nums transition-colors hover:bg-secondary aria-pressed:border-primary aria-pressed:bg-info-bg focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60';

/** 해석이 세부 치수 안내(DIMENSIONS_APPROXIMATE)를 붙이면 화면 문구로 대신 쓴다 */
const APPROXIMATE = 'DIMENSIONS_APPROXIMATE';

type FieldKey = keyof DraftErrors;

const isPreset = (size: string) =>
  (SIZE_PRESETS_MM as readonly number[]).includes(Number(size));

/**
 * 만들기 전 확인 (와이어프레임 GenConfirm "이렇게 만들게요"). AI가 읽은 내용과 크기(가장 긴 변) · 키링 고리를 고쳐
 * '이대로 만들기'로 접수한다. 크기는 해석값, 없으면 40mm(213 C5). 키링 고리 줄은 해석에 고리가 있을 때만 보인다.
 * 크기는 30 · 40 · 60 · 직접 입력 중 하나를 고르고, 직접 입력일 때만 칸을 보인다(같은 값을 칩과 칸에 두 번 보이지 않게).
 * 값을 고치면 해석 문장(summaryKo)의 숫자가 맞지 않으므로 "아기 고양이 피규어 · 가장 긴 변 60mm"처럼 값만 굵게 다시 쓴다.
 * 올린 파일을 고칠 때는 무엇을 고치는지 원본 파일 이름을 보인다(BE 화면 흐름 문서 ③).
 * 그만두거나 치수 때문에 실패한 뒤 돌아오면(startDraft) 그때 고른 값으로 연다.
 * 고리만 다는 정밀 편집에서 '달기'를 끄면 바꿀 것이 없어 '이대로 만들기'를 끄고 할 일을 보인다.
 * 글을 고치거나 더 바꿀 점은 아래 입력창에 쓴다(useTextToModel.appendText) — 카드에 '글 고치기'를 두지 않는다.
 * AI 대화 카드 틀은 02 공통 부품이 오면 그것으로 바꾼다 (S15P31D110-236)
 */
export function GenConfirm({
  interpretation,
  startDraft,
  sourceName,
  onConfirm,
  submitting,
  error,
  disabled = false,
}: Readonly<{
  interpretation: ModelInterpretation;
  /** 다시 열 때 채울 값 (useTextToModel의 confirm 단계 draft). 없으면 해석값 */
  startDraft?: GenDraft;
  /** 올린 파일을 고칠 때 그 파일 이름 */
  sourceName?: string;
  /** 접수 본문. 올린 파일을 고칠 때의 원본 파일은 흐름(useTextToModel.confirm)이 붙인다 */
  onConfirm: (body: ModelJobCreate) => void;
  submitting: boolean;
  /** 접수 실패 문구 */
  error: string | null;
  disabled?: boolean;
}>) {
  const titleId = useId();
  const [draft, setDraft] = useState<GenDraft>(
    () => startDraft ?? initialDraft(interpretation),
  );
  const [customSize, setCustomSize] = useState(
    () => !isPreset((startDraft ?? initialDraft(interpretation)).size),
  );
  const [touched, setTouched] = useState<ReadonlySet<FieldKey>>(
    () => new Set(),
  );
  // 다른 해석이 오면(같은 카드에 새 글) 처음 값으로 되돌린다 (렌더 중 상태 맞추기)
  const [baseId, setBaseId] = useState(interpretation.interpretationId);
  if (baseId !== interpretation.interpretationId) {
    const next = initialDraft(interpretation);
    setBaseId(interpretation.interpretationId);
    setDraft(next);
    setCustomSize(!isPreset(next.size));
    setTouched(new Set());
  }
  const inputs = useRef<Partial<Record<FieldKey, HTMLInputElement | null>>>({});
  // '직접 입력'을 누르면 나타나는 칸으로 바로 간다
  const focusSize = useRef(false);
  const generate = isGenerate(interpretation);
  const errors = draftErrors(draft, interpretation);
  const shown = (key: FieldKey) => (touched.has(key) ? errors[key] : undefined);
  const touch = (key: FieldKey) =>
    setTouched((prev) => (prev.has(key) ? prev : new Set(prev).add(key)));
  const locked = disabled || submitting;
  const keyring = draft.keyring;
  const notes = interpretation.warnings.filter((w) => w.code !== APPROXIMATE);
  // 보낼 연산이 없으면 서버가 400을 돌려주므로 보내지 않는다
  const empty = isEmptyEdit(interpretation, draft);
  const emptyId = `${titleId}-empty`;
  const kind = interpretation.plan?.generative?.mode ?? 'PRECISE_EDIT';
  // 고친 값이 있으면 다시 쓴 한 줄, 쓸 값이 하나도 없으면(모두 범위 밖) AI 문장 그대로
  const spec = draftSpec(draft, interpretation, errors);
  const edited =
    isDraftEdited(draft, interpretation) && Object.values(spec).some(Boolean);
  const errorLine = (key: FieldKey) => {
    const message = shown(key);
    return message ? [{ id: `${titleId}-${key}-error`, message }] : [];
  };

  const submit = () => {
    if (empty) return;
    const invalid = (Object.keys(errors) as FieldKey[])[0];
    if (invalid) {
      setTouched(new Set(Object.keys(errors) as FieldKey[]));
      inputs.current[invalid]?.focus();
      return;
    }
    onConfirm(createBody(interpretation, draft));
  };

  const pickSize = (mm: number) => {
    setCustomSize(false);
    setDraft((prev) => ({ ...prev, size: String(mm) }));
    setTouched((prev) => {
      const next = new Set(prev);
      next.delete('size');
      return next;
    });
  };

  // 이름 · 입력 · 단위를 한 덩어리로 묶어 좁은 화면에서도 "구멍 [4] mm"가 갈라지지 않게 한다
  const numberInput = (
    key: FieldKey,
    {
      value,
      label,
      prefix,
      range,
      onChange,
    }: {
      value: string;
      label: string;
      prefix?: string;
      range: { min: number; max: number };
      onChange: (text: string) => void;
    },
  ) => (
    <span className="inline-flex items-center gap-1.5 text-label text-muted-foreground">
      {prefix}
      <Input
        ref={(node) => {
          inputs.current[key] = node;
          if (node && key === 'size' && focusSize.current) {
            focusSize.current = false;
            node.focus();
          }
        }}
        type="number"
        inputMode="decimal"
        step="any"
        min={range.min}
        max={range.max}
        value={value}
        aria-label={label}
        aria-invalid={shown(key) ? true : undefined}
        aria-describedby={shown(key) ? `${titleId}-${key}-error` : undefined}
        onChange={(event) => onChange(event.currentTarget.value)}
        onBlur={() => touch(key)}
        disabled={locked}
        // 마우스를 올리면 생기는 위아래 화살표가 좁은 칸을 가리지 않게 숨긴다
        className="min-h-11 w-16 [appearance:textfield] px-2 py-2 text-center tabular-nums [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      mm
    </span>
  );
  const setKeyring = (patch: Partial<NonNullable<GenDraft['keyring']>>) =>
    setDraft((prev) =>
      prev.keyring ? { ...prev, keyring: { ...prev.keyring, ...patch } } : prev,
    );

  return (
    <section
      aria-labelledby={titleId}
      className="grid gap-4 rounded-card border border-border bg-card p-4"
    >
      <h3 id={titleId} className="text-title font-semibold">
        이렇게 만들게요
      </h3>
      {!generate && sourceName && (
        <p className="truncate text-caption text-muted-foreground">
          원본 · {sourceName}
        </p>
      )}
      {/* 마지막 줄에 "만들어요." 한 낱말만 남지 않게 줄 나눔을 고르게 한다 */}
      <p className="text-label text-pretty">
        {edited ? (
          <EditedSummary spec={spec} />
        ) : (
          <Sentences text={interpretation.summaryKo} />
        )}
      </p>

      {generate && (
        <Row label="크기 · 가장 긴 변" errors={errorLine('size')}>
          {SIZE_PRESETS_MM.map((mm) => (
            <button
              key={mm}
              type="button"
              aria-pressed={!customSize && Number(draft.size) === mm}
              aria-label={`${mm}mm`}
              onClick={() => pickSize(mm)}
              disabled={locked}
              className={chipClassName}
            >
              {mm}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={customSize}
            onClick={() => {
              focusSize.current = true;
              setCustomSize(true);
            }}
            disabled={locked}
            className={chipClassName}
          >
            직접 입력
          </button>
          {/* 칸은 칩 아래 줄에 두어 오류 문구가 칸 바로 아래에 오게 한다 */}
          {customSize && (
            <div className="basis-full">
              {numberInput('size', {
                value: draft.size,
                label: '가장 긴 변',
                range: SIZE_RANGE,
                onChange: (size) => setDraft((prev) => ({ ...prev, size })),
              })}
            </div>
          )}
        </Row>
      )}

      {keyring && (
        <Row
          label="키링 고리"
          errors={[...errorLine('hole'), ...errorLine('band')]}
        >
          <button
            type="button"
            aria-pressed={keyring.enabled}
            onClick={() => setKeyring({ enabled: !keyring.enabled })}
            disabled={locked}
            className={chipClassName}
          >
            달기
          </button>
          {/* 구멍 · 두께는 '달기' 아래 줄에 나란히 두어 좁은 화면에서도 한 칸만 떨어지지 않게 한다 */}
          {keyring.enabled && (
            <div className="flex basis-full flex-wrap gap-x-4 gap-y-2">
              {numberInput('hole', {
                value: keyring.hole,
                label: '고리 구멍 지름',
                prefix: '구멍',
                range: HOLE_RANGE,
                onChange: (hole) => setKeyring({ hole }),
              })}
              {numberInput('band', {
                value: keyring.band,
                label: '고리 두께',
                prefix: '두께',
                range: BAND_RANGE,
                onChange: (band) => setKeyring({ band }),
              })}
            </div>
          )}
        </Row>
      )}

      {generate && (
        // 문장마다 한 줄씩, 좁은 화면에서 접히면 줄 길이를 고르게 해 "수 있어요."만 남지 않게 한다
        <p className="grid rounded-card bg-secondary px-3 py-2.5 text-label text-muted-foreground">
          <span className="text-balance">
            AI가 만든 모양은 세부 치수가 정확하지 않을 수 있어요.
          </span>{' '}
          <span className="text-balance">
            {keyring?.enabled
              ? '전체 크기와 고리 구멍은 정확히 맞춰요.'
              : '전체 크기는 정확히 맞춰요.'}
          </span>
        </p>
      )}
      {/* 형태 편집도 생성형 단계를 거쳐 세부 치수를 약속하지 않는다 (계약 5.1 DIMENSIONS_APPROXIMATE) */}
      {kind === 'SHAPE_EDIT' && (
        <p className="rounded-card bg-secondary px-3 py-2.5 text-label text-balance text-muted-foreground">
          AI가 고친 부분은 세부 치수가 정확하지 않을 수 있어요.
        </p>
      )}
      {notes.length > 0 && (
        <ul className="grid gap-1 text-caption text-muted-foreground">
          {notes.map((note) => (
            <li key={note.code}>
              <Sentences text={note.message} />
            </li>
          ))}
        </ul>
      )}

      {error && (
        <p role="alert" className="text-label text-danger">
          <Sentences text={error} />
        </p>
      )}
      {empty && (
        <p id={emptyId} className="text-label text-muted-foreground">
          {keyring
            ? '고리를 달거나 바꿀 점을 입력창에 적어주세요.'
            : '바꿀 점을 입력창에 적어주세요.'}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          onClick={submit}
          loading={submitting}
          loadingText="보내는 중"
          disabled={disabled || empty}
          aria-describedby={empty ? emptyId : undefined}
        >
          이대로 만들기 · {typicalDuration(kind)}
        </Button>
      </div>
    </section>
  );
}

/** 고친 값으로 다시 쓴 요약. 와이어프레임처럼 대상 · 크기 · 키링 고리를 굵게 쓴다 */
function EditedSummary({ spec }: Readonly<{ spec: SpecParts }>) {
  // 조사 "로"는 마지막 값에 붙여 "(구멍 4mm) / 로"처럼 갈라지지 않게 한다
  const parts: { key: string; render: (tail: string) => ReactNode }[] = [];
  if (spec.subjectKo) {
    const subject = spec.subjectKo;
    parts.push({
      key: 'subject',
      render: (tail) => (
        <>
          <strong>{subject}</strong>
          {tail}
        </>
      ),
    });
  }
  if (spec.maxDimensionMm !== undefined) {
    const size = spec.maxDimensionMm;
    parts.push({
      key: 'size',
      render: (tail) => (
        <>
          가장 긴 변{' '}
          <span className="whitespace-nowrap">
            <strong>{size}mm</strong>
            {tail}
          </span>
        </>
      ),
    });
  }
  if (spec.holeDiameterMm !== undefined) {
    const hole = spec.holeDiameterMm;
    parts.push({
      key: 'loop',
      render: (tail) => (
        <>
          <strong>키링 고리</strong>
          <span className="whitespace-nowrap">
            (구멍 {hole}mm){tail}
          </span>
        </>
      ),
    });
  }
  return (
    <>
      {parts.map((part, index) => (
        <span key={part.key}>
          {index > 0 && ' · '}
          {part.render(index === parts.length - 1 ? '로' : '')}
        </span>
      ))}{' '}
      만들어요.
    </>
  );
}

/** 이름 · 입력 줄. AI 대화 칸이 좁아 이름을 위에 두고, 입력은 넘치면 다음 줄로 내려간다 */
function Row({
  label,
  errors,
  children,
}: Readonly<{
  label: string;
  /** 입력의 aria-describedby가 가리키는 오류 문구 */
  errors: { id: string; message: string }[];
  children: ReactNode;
}>) {
  const labelId = useId();
  return (
    <div role="group" aria-labelledby={labelId} className="grid gap-1.5">
      <span id={labelId} className="text-label text-muted-foreground">
        {label}
      </span>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
      {errors.map((error) => (
        <p key={error.id} id={error.id} className="text-caption text-danger">
          {error.message}
        </p>
      ))}
    </div>
  );
}

/** 확인하는 동안 모델 자리 (와이어프레임 GenConfirm 왼쪽). 3D 뷰어 자리처럼 글만 둔다 */
export function GenConfirmStage({
  kind,
}: Readonly<{ kind: 'GENERATE' | 'SHAPE_EDIT' | 'PRECISE_EDIT' }>) {
  return (
    <div className="grid justify-items-center gap-1.5 px-4 py-10 text-center">
      <p className="text-title font-semibold">
        확인하면 여기서 모양을 만들어요
      </p>
      <p className="text-label text-muted-foreground">
        보통 {typicalDuration(kind)} · 그동안 다른 모델 조건을 골라도 돼요
      </p>
    </div>
  );
}
