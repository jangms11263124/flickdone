'use client';

import { useId, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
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
  type KeyringKind,
  type SpecParts,
} from '../utils/plan-draft';
import { ChoiceChips } from '@/components/chat/choice-chips';
import { MmInput, ValueRow } from './value-row';

// 선택지 칩: 고르면 파란 테두리 (02 AI 제안 칩 · 후처리 칩과 같은 모양)
const chipClassName =
  'relative inline-flex min-h-9 min-w-9 items-center justify-center rounded-button border border-input bg-background px-3 text-label after:absolute after:inset-x-0 after:-inset-y-1 tabular-nums transition-colors hover:bg-secondary aria-pressed:border-primary aria-pressed:bg-info-bg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60';

/** 해석이 세부 치수 안내(DIMENSIONS_APPROXIMATE)를 붙이면 화면 문구로 대신 쓴다 */
const APPROXIMATE = 'DIMENSIONS_APPROXIMATE';

type FieldKey = keyof DraftErrors;

const isPreset = (size: string) =>
  (SIZE_PRESETS_MM as readonly number[]).includes(Number(size));

/** 보낼 것이 없을 때(키링만 다는 편집에서 키링을 끔) 할 일 */
function emptyNote(keyring: KeyringKind | undefined): string {
  switch (keyring) {
    case 'HOLE':
      return '키링 구멍을 뚫거나 바꿀 점을 입력창에 적어주세요.';
    case 'LOOP':
      return '고리를 달거나 바꿀 점을 입력창에 적어주세요.';
    default:
      return '바꿀 점을 입력창에 적어주세요.';
  }
}

/** 크기 선택지 중 '직접 입력' */
const CUSTOM_SIZE = 'custom';

/** 지금 크기가 30 · 40 · 60 중 하나면 그 값, 아니면 고른 것 없음 */
const sizePreset = (size: string) =>
  isPreset(size) ? String(Number(size)) : null;

/**
 * 만들기 전 확인 (와이어프레임 GenConfirm "이렇게 만들게요"). AI가 읽은 내용과 크기(가장 긴 변) · 키링을 고쳐
 * '이대로 만들기'로 접수한다. 크기는 해석값, 없으면 40mm(213 C5). 키링 줄은 해석에 키링이 있을 때만 보인다.
 * 키링 구멍(KEYRING_HOLE)은 자리 · 크기를 서버가 모양을 보고 정해 '뚫기'로 켜고 끄기만 하고,
 * 예전 해석의 키링 고리(KEYRING_LOOP)는 '달기'와 구멍 지름 · 두께 칸을 둔다 (S15P31D110-371).
 * 크기는 30 · 40 · 60 · 직접 입력 중 하나를 고르고, 직접 입력일 때만 칸을 보인다(같은 값을 칩과 칸에 두 번 보이지 않게).
 * 값을 고치면 해석 문장(summaryKo)의 숫자가 맞지 않으므로 "아기 고양이 피규어 · 가장 긴 변 60mm"처럼 값만 굵게 다시 쓴다.
 * 올린 파일을 고칠 때는 무엇을 고치는지 원본 파일 이름을 보인다(BE 화면 흐름 문서 ③).
 * 그만두거나 치수 때문에 실패한 뒤 돌아오면(startDraft) 그때 고른 값으로 연다.
 * 키링만 다는 정밀 편집에서 '달기' · '뚫기'를 끄면 바꿀 것이 없어 '이대로 만들기'를 끄고 할 일을 보인다.
 * 정밀 편집에서 그만두거나 실패해 돌아온 확인 단계(useTextToModel.preciseValues)에는 이 카드 대신 PreciseValues를 둔다.
 * 글을 고치거나 더 바꿀 점은 아래 입력창에 쓴다(useTextToModel.appendText) — 카드에 '글 고치기'를 두지 않는다.
 * AI 대화 카드 틀은 02 공통 부품이 오면 그것으로 바꾼다 (S15P31D110-236)
 */
export function GenConfirm({
  interpretation,
  startDraft,
  sourceName,
  trial = false,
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
  /**
   * 색 없는 올린 파일(STL · OBJ)을 고치는 형태 편집이면 true: 범위가 정해질 때까지 시험 기능으로 알린다 (계약 C6, S15P31D110-235).
   * 말로 만든 모양을 고칠 때는 두지 않는다
   */
  trial?: boolean;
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
  const keyringHole = keyring?.kind === 'HOLE';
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
    <MmInput
      ref={(node) => {
        inputs.current[key] = node;
        if (node && key === 'size' && focusSize.current) {
          focusSize.current = false;
          node.focus();
        }
      }}
      value={value}
      label={label}
      prefix={prefix}
      range={range}
      errorId={shown(key) ? `${titleId}-${key}-error` : undefined}
      onChange={onChange}
      onBlur={() => touch(key)}
      disabled={locked}
    />
  );
  const toggleKeyring = () =>
    setDraft((prev) =>
      prev.keyring
        ? {
            ...prev,
            keyring: { ...prev.keyring, enabled: !prev.keyring.enabled },
          }
        : prev,
    );
  const setLoop = (patch: { hole?: string; band?: string }) =>
    setDraft((prev) =>
      prev.keyring?.kind === 'LOOP'
        ? { ...prev, keyring: { ...prev.keyring, ...patch } }
        : prev,
    );

  return (
    <section
      aria-labelledby={titleId}
      // 다른 AI 글(ChatCard)처럼 상자 없이 둔다. 상자 안에 칩 · 칸 상자가 또 들어가 겹쳐 보였다
      className="grid gap-3 text-label"
    >
      <h3 id={titleId} className="font-semibold text-foreground">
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
        <ValueRow label="크기 · 가장 긴 변" errors={errorLine('size')}>
          {/* 02 공통 선택지 칩: 크기 프리셋 · 직접 입력 라디오 묶음 */}
          <ChoiceChips
            legend="크기 · 가장 긴 변"
            options={[
              ...SIZE_PRESETS_MM.map((mm) => ({
                value: String(mm),
                label: (
                  <span className="tabular-nums">
                    {mm}
                    <span className="sr-only">mm</span>
                  </span>
                ),
              })),
              { value: CUSTOM_SIZE, label: '직접 입력' },
            ]}
            value={customSize ? CUSTOM_SIZE : sizePreset(draft.size)}
            onValueChange={(value) => {
              if (value === CUSTOM_SIZE) {
                focusSize.current = true;
                setCustomSize(true);
              } else pickSize(Number(value));
            }}
            disabled={locked}
            size="sm"
            className="contents"
          />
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
        </ValueRow>
      )}

      {keyring && (
        <ValueRow
          label={keyringHole ? '키링 구멍' : '키링 고리'}
          errors={[...errorLine('hole'), ...errorLine('band')]}
        >
          <button
            type="button"
            aria-pressed={keyring.enabled}
            onClick={toggleKeyring}
            disabled={locked}
            className={chipClassName}
          >
            {keyringHole ? '뚫기' : '달기'}
          </button>
          {/* 구멍 · 두께는 '달기' 바로 옆에 붙인다. 좁으면 둘이 함께 다음 줄로 내려간다.
              키링 구멍은 자리 · 크기를 서버가 정해 칸이 없다 */}
          {keyring.kind === 'LOOP' && keyring.enabled && (
            <div className="flex flex-wrap gap-x-3 gap-y-1.5">
              {numberInput('hole', {
                value: keyring.hole,
                label: '고리 구멍 지름',
                prefix: '구멍',
                range: HOLE_RANGE,
                onChange: (hole) => setLoop({ hole }),
              })}
              {numberInput('band', {
                value: keyring.band,
                label: '고리 두께',
                prefix: '두께',
                range: BAND_RANGE,
                onChange: (band) => setLoop({ band }),
              })}
            </div>
          )}
        </ValueRow>
      )}

      {generate && (
        // 문장마다 한 줄씩, 좁은 화면에서 접히면 줄 길이를 고르게 해 "수 있어요."만 남지 않게 한다
        <p className="grid rounded-field bg-secondary px-3 py-2 text-caption text-muted-foreground">
          <span className="text-balance">
            AI가 만든 모양은 세부 치수가 정확하지 않을 수 있어요.
          </span>{' '}
          <span className="text-balance">
            {keyring?.kind === 'LOOP' && keyring.enabled
              ? '전체 크기와 고리 구멍은 정확히 맞춰요.'
              : '전체 크기는 정확히 맞춰요.'}
          </span>
          {keyringHole && keyring.enabled && (
            <>
              {' '}
              <span className="text-balance">
                키링 구멍 자리는 모양을 보고 정해요.
              </span>
            </>
          )}
        </p>
      )}
      {/* 형태 편집도 생성형 단계를 거쳐 세부 치수를 약속하지 않는다 (계약 5.1 DIMENSIONS_APPROXIMATE).
          색 없는 올린 파일의 형태 편집은 범위가 정해질 때까지 시험 기능으로 알린다 (계약 C6, S15P31D110-235) */}
      {kind === 'SHAPE_EDIT' && (
        <p className="grid rounded-field bg-secondary px-3 py-2 text-caption text-muted-foreground">
          {trial && (
            <span className="text-balance">모양 바꾸기는 시험 기능이에요.</span>
          )}{' '}
          <span className="text-balance">
            AI가 고친 부분은 세부 치수가 정확하지 않을 수 있어요.
          </span>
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
          {emptyNote(keyring?.kind)}
        </p>
      )}
      {/* 앞으로 나아가는 버튼은 카드 오른쪽 끝에 둔다. 걸리는 시간은 모델 자리(예상 시간)에서 알린다 */}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          variant="primary"
          onClick={submit}
          loading={submitting}
          loadingText="보내는 중"
          disabled={disabled || empty}
          aria-describedby={empty ? emptyId : undefined}
        >
          이대로 만들기
        </Button>
      </div>
    </section>
  );
}

/** 고친 값으로 다시 쓴 요약. 와이어프레임처럼 대상 · 크기 · 키링을 굵게 쓴다. 접수한 뒤 대화에 남기는 요약(GenChat)도 쓴다 */
export function EditedSummary({ spec }: Readonly<{ spec: SpecParts }>) {
  // 조사 "로"는 마지막 값에 붙여 "(구멍 4mm) / 로"처럼 갈라지지 않게 한다. 받침으로 끝나는 '키링 구멍' 뒤는 '으로'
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
  if (spec.keyringHole) {
    parts.push({
      key: 'keyring-hole',
      render: (tail) => (
        <>
          <strong>키링 구멍</strong>
          {tail && '으로'}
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
        예상 시간 {typicalDuration(kind)}
      </p>
    </div>
  );
}
