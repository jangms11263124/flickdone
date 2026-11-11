'use client';

import { useEffect, useId, useRef, type ReactNode } from 'react';
import { FileText, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useWindowFileDrop } from '../hooks/use-window-file-drop';
import type { LengthUnit } from '../utils/model-file';
import { UnitField } from './unit-field';

type ModelDropZoneProps = {
  unit: LengthUnit;
  onUnitChange: (unit: LengthUnit) => void;
  onFiles: (files: File[]) => void;
  disabled?: boolean;
  /** 같은 화면에서 말로 만들기를 쓸 수 있으면 가운데 문장에서 말로 만들기도 안내한다. 닫혀 있으면(운영 빌드) 파일만 안내한다 */
  textToModel?: boolean;
  /**
   * 좁은 화면(lg 미만)에서 '파일 선택' 아래 '말로 만들기'를 누름. 말로 만들기 입력창이 두 칸을 쌓은 아래에 있어 첫 화면에서 가게 한다.
   * 없으면 버튼을 두지 않는다 (S15P31D110-344)
   */
  onTextToModel?: () => void;
  /** 파일을 올리면 빈 칸 안내 대신 미리보기 칸에 그릴 것 (고른 파일의 3D). 있으면 가운데 안내 · 버튼을 두지 않는다 */
  stage?: ReactNode;
  /** 올린 파일 칩 줄. 머리 줄 '미리보기' 옆에 둔다(제작 조건 화면과 같은 자리) */
  tray?: ReactNode;
  /** 미리보기 아래, 기준 줄 위에 둘 것 (다음 할 일) */
  children?: ReactNode;
  className?: string;
};

/**
 * 02 모델 준비 왼쪽 미리보기 칸 (와이어프레임 v1.1 QuoteNewEmpty · QuoteNewDrag).
 * 가운데 '파일 선택', 아래 줄에 형식 · 용량 한 줄과 단위. 단위는 올리기 전에 고른다(업로드 뒤 못 바꿈, docs/screens.md 5장 36번).
 * 벽 두께 · 크기 제한은 올리기 전에 알리지 않는다. 올린 뒤 제작 조건 화면의 제작 검사(DFM)가 그 파일의 결과로 알린다 (S15P31D110-344).
 * 파일은 화면 어디에 놓아도 올라가고, 끌고 있는 동안 이 칸 전체를 파란 점선으로 바꾼다.
 * 끌어다 놓기 안내는 가운데 문장 하나만 둔다(머리 줄에 안내 · 끄는 파일 수를 되풀이하지 않음, 터치 화면은 '고르거나', docs/screens.md 5장 40번).
 * 말로 만들기가 닫혀 있으면 할 수 없는 일을 안내하지 않게 파일 고르기만 쓴다.
 * 끌어다 놓기는 마우스 전용이라 같은 일을 '파일 선택' 버튼으로도 한다 (14 접근성 규칙 1).
 * 아이콘은 빈 칸 그림 · 기준 줄 문서 · 끌 때 위 화살표처럼 뜻이 있는 것만 둔다(머리 상자 · 버튼 +는 뺌, 5장 19번)
 */
export function ModelDropZone({
  unit,
  onUnitChange,
  onFiles,
  disabled = false,
  textToModel = false,
  onTextToModel,
  stage,
  tray,
  children,
  className,
}: Readonly<ModelDropZoneProps>) {
  const inputRef = useRef<HTMLInputElement>(null);
  const pickRef = useRef<HTMLButtonElement>(null);
  // 마지막 파일을 빼 미리보기가 빈 칸으로 돌아오면 사라진 칩 대신 '파일 선택'으로 포커스를 옮긴다 (S15P31D110-344)
  const hadStage = useRef(false);
  const hasStage = Boolean(stage);
  useEffect(() => {
    const was = hadStage.current;
    hadStage.current = hasStage;
    const doc = pickRef.current?.ownerDocument;
    if (!was || hasStage || !doc) return;
    if (!doc.activeElement || doc.activeElement === doc.body) {
      pickRef.current?.focus();
    }
  }, [hasStage]);
  const titleId = useId();
  const hintId = useId();
  const { dragging } = useWindowFileDrop(onFiles, !disabled);
  // 올리는 파일이 있지만 미리보기를 넘기지 않은 화면(제작 조건 화면의 빈 견적)은 빈 칸 안내를 줄인다
  const compact = Boolean(children) && !stage;

  const pick = (list: FileList | null) => {
    if (disabled || !list || list.length === 0) return;
    onFiles(Array.from(list));
  };

  return (
    <section
      aria-labelledby={titleId}
      data-dragging={dragging || undefined}
      className={cn(
        // 좁은 화면은 아래 대화 칸이 첫 화면에 가깝게 낮게 둔다(3D 뷰어 전에는 빈 자리라서)
        'flex min-h-[18rem] flex-col overflow-hidden rounded-board border border-border bg-card transition-colors data-dragging:border-primary lg:min-h-0',
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border px-4 py-3">
        <h2 id={titleId} className="text-label font-semibold">
          미리보기
        </h2>
        {tray && (
          <div className="ml-auto min-w-0 max-w-full max-md:w-full">{tray}</div>
        )}
      </div>

      {/* 끄는 동안 안내는 원래 내용 위에 겹쳐 그린다(같은 칸). 원래 내용을 빼면 커서 아래 요소가 문서에서 떨어져
          끌고 나간 것을 놓치고(안내가 남음), '파일 선택' 버튼의 키보드 포커스도 사라진다 */}
      <div className="grid min-h-0 flex-1 overflow-y-auto bg-stage p-3">
        {stage && (
          <div className="col-start-1 row-start-1 flex min-h-0 flex-col">
            {stage}
          </div>
        )}
        <div
          hidden={Boolean(stage)}
          className={cn(
            'col-start-1 row-start-1 grid place-content-center justify-items-center gap-3 p-6 text-center',
            disabled && 'opacity-60',
          )}
        >
          {/* 올리는 파일이 있으면(compact) 빈 칸 안내를 거두고 '더 올리기'만 조용히 둔다. 그때 회원 글은 조건 글이 되므로 말로 만들기를 안내하지 않고,
              주 버튼은 아래 다음 할 일('올린 파일로 계속' · '다시 시도')에 양보한다 (S15P31D110-344, docs/ui-rules.md 2.1) */}
          {compact ? (
            <p className="text-label text-muted-foreground">
              파일을{' '}
              <span className="pointer-coarse:hidden">끌어다 놓거나 </span>더
              골라주세요.
            </p>
          ) : (
            <>
              <ModelPlaceholder className="mb-2 size-28 text-primary max-lg:mb-0 max-lg:size-16" />
              <p className="text-title font-semibold">3D 파일을 올려주세요</p>
              {/* 터치 화면은 끌어다 놓기가 없어 '고르거나'로 쓴다. 말로 만들기 칸은 좁으면 아래, 넓으면 오른쪽 */}
              {textToModel ? (
                <p className="text-label text-muted-foreground">
                  파일을{' '}
                  <span className="pointer-coarse:hidden">끌어다 놓거나</span>
                  <span className="hidden pointer-coarse:inline">고르거나</span>
                  , <span className="lg:hidden">아래에서</span>
                  <span className="hidden lg:inline">오른쪽에서</span> 말로
                  만들어보세요.
                </p>
              ) : (
                <p className="text-label text-muted-foreground">
                  파일을{' '}
                  <span className="pointer-coarse:hidden">끌어다 놓거나 </span>
                  골라주세요.
                </p>
              )}
            </>
          )}
          <Button
            ref={pickRef}
            variant={compact ? 'secondary' : 'primary'}
            disabled={disabled}
            aria-describedby={hintId}
            onClick={() => inputRef.current?.click()}
            className={compact ? undefined : 'mt-2'}
          >
            {compact ? '파일 더 올리기' : '파일 선택'}
          </Button>
          {textToModel && !compact && onTextToModel && (
            <Button
              variant="secondary"
              disabled={disabled}
              onClick={onTextToModel}
              className="lg:hidden"
            >
              말로 만들기
            </Button>
          )}
          {/* accept로 확장자를 거르면 iOS Safari가 STL · OBJ를 고를 수 없게 막아서 두지 않는다. 형식은 checkModelFile이 거른다 */}
          <input
            ref={inputRef}
            type="file"
            multiple
            hidden
            onChange={(event) => {
              pick(event.currentTarget.files);
              // 같은 파일을 다시 골라도 onChange가 오도록 비운다
              event.currentTarget.value = '';
            }}
          />
        </div>
        {dragging && (
          // 아래 내용이 비치지 않게 칸 바탕을 깔고, 마우스는 아래 요소로 그대로 보낸다
          <div className="pointer-events-none col-start-1 row-start-1 rounded-stage bg-stage">
            <div className="grid h-full place-content-center justify-items-center gap-3 rounded-stage border-2 border-dashed border-primary bg-info-bg/40 p-6 text-center">
              <span className="grid size-14 place-items-center rounded-full bg-primary text-primary-foreground">
                <Upload className="size-6" aria-hidden="true" />
              </span>
              <p className="text-title font-semibold">놓으면 바로 올라가요</p>
              <p className="text-label text-muted-foreground">
                STL · OBJ만 올라가요
              </p>
            </div>
          </div>
        )}
      </div>

      {/* 다음 할 일 줄은 내용만큼만 차지한다. 파일이 늘어도 미리보기 칸이 줄지 않게 파일은 칩 줄에 둔다 (S15P31D110-344) */}
      {children && (
        <div className="grid shrink-0 gap-4 border-t border-border p-4">
          {children}
        </div>
      )}

      {/* 올리기 전 안내는 한 줄로 조용히 둔다. 단위만 고를 것이라 오른쪽에 둔다 */}
      <div className="flex flex-wrap items-center gap-x-4 border-t border-border px-4 py-1.5">
        <FileText
          className="size-5 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        <p
          id={hintId}
          className="min-w-0 flex-[1_1_14rem] text-label text-muted-foreground"
        >
          STL · OBJ · 파일당 100MB까지 · 여러 파일 가능
        </p>
        <UnitField
          value={unit}
          onValueChange={onUnitChange}
          disabled={disabled}
        />
      </div>
    </section>
  );
}

/** 모델 자리 그림 (와이어프레임 v1.1 선으로 그린 상자와 위 화살표). 꾸밈이라 읽지 않는다 */
function ModelPlaceholder({ className }: Readonly<{ className?: string }>) {
  return (
    <svg
      viewBox="0 0 120 120"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M60 14 104 36 60 58 16 36Z" />
      <path d="M16 36v48l44 22 44-22V36M60 58v48" />
      <path d="M60 84V36" strokeDasharray="4 4" opacity="0.6" />
      <path d="m50 46 10-10 10 10" />
      <g fill="currentColor" stroke="none">
        <circle cx="60" cy="14" r="2.5" />
        <circle cx="104" cy="36" r="2.5" />
        <circle cx="16" cy="36" r="2.5" />
        <circle cx="60" cy="58" r="2.5" />
      </g>
    </svg>
  );
}
