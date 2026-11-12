'use client';

import * as React from 'react';
import { CircleAlert } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Label } from './label';

type FieldContextValue = {
  id: string;
  describedBy: string | undefined;
  invalid: boolean;
};

const FieldContext = React.createContext<FieldContextValue | null>(null);

type FieldProps = {
  label: React.ReactNode;
  /** 입력 아래 설명. 입력의 aria-describedby로 연결된다 */
  description?: React.ReactNode;
  /** 오류 문구. 있으면 입력에 aria-invalid가 붙고 설명과 함께 읽힌다 */
  error?: React.ReactNode;
  /**
   * 제출 단계 없이 바로 저장되는 칸(02 수량 · 희망 수령일): 오류가 생기면 바로 읽는다(role="alert").
   * 제출할 때 첫 오류 칸으로 포커스를 옮기는 폼은 두지 않는다(포커스와 함께 읽혀 두 번 읽는다)
   */
  announceError?: boolean;
  className?: string;
  /**
   * 입력 하나 (Input · Textarea · NativeSelect · Select). id는 입력에 주고, 없으면 자동으로 만든다.
   * Select는 열기 칸(SelectTrigger)이 id를 받는다
   */
  children: React.ReactNode;
};

/**
 * label · 입력 · 설명 · 오류를 한 묶음으로 둔다 (디자인 시스템 Field 계약).
 * 안의 입력에 id · aria-describedby · aria-invalid를 자동으로 붙인다.
 * 오류 문구는 입력에 연결돼 읽히므로 role="alert"를 쓰지 않는다. 화면에서 제출할 때 첫 오류 입력으로 포커스를 옮긴다.
 * 제출 단계가 없는 칸만 announceError로 바로 읽는다 (docs/ui-rules.md 10.4)
 */
function Field({
  label,
  description,
  error,
  announceError = false,
  className,
  children,
}: Readonly<FieldProps>) {
  const autoId = React.useId();
  const controlId = childId(children) ?? autoId;
  const invalid = Boolean(error);
  const descriptionId = description ? `${controlId}-description` : undefined;
  const errorId = invalid ? `${controlId}-error` : undefined;
  const describedBy = joinIds(descriptionId, errorId);
  const context = React.useMemo(
    () => ({ id: controlId, describedBy, invalid }),
    [controlId, describedBy, invalid],
  );

  return (
    <div
      data-slot="field"
      data-invalid={invalid || undefined}
      className={cn('grid min-w-0 gap-2', className)}
    >
      <Label htmlFor={controlId}>{label}</Label>
      <FieldContext value={context}>{children}</FieldContext>
      {description && (
        <p
          id={descriptionId}
          data-slot="field-description"
          className="text-label text-muted-foreground"
        >
          {description}
        </p>
      )}
      {invalid && (
        // 색만으로 오류를 알리지 않도록 아이콘을 붙인다 (와이어프레임 01-2 · 14 접근성 규칙)
        <p
          id={errorId}
          role={announceError ? 'alert' : undefined}
          data-slot="field-error"
          className="flex items-start gap-1.5 text-label text-danger"
        >
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}
    </div>
  );
}

type ControlProps = {
  id?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: React.AriaAttributes['aria-invalid'];
};

/** Field 안의 입력이면 Field가 정한 id · aria-describedby · aria-invalid를 붙인다. 밖이면 그대로 */
function useFieldControl<P extends ControlProps>(props: P): P {
  const field = React.useContext(FieldContext);
  if (!field) return props;

  return {
    ...props,
    id: field.id,
    'aria-describedby': joinIds(field.describedBy, props['aria-describedby']),
    'aria-invalid': props['aria-invalid'] ?? (field.invalid || undefined),
  };
}

/** Field 안이면 입력 id, 밖이면 undefined. 입력 옆 버튼을 aria-controls로 입력에 이을 때 쓴다 */
function useFieldControlId(): string | undefined {
  return React.useContext(FieldContext)?.id;
}

/** 입력에 직접 준 id. label과 입력이 같은 id를 쓰도록 Field가 먼저 읽는다 */
function childId(children: React.ReactNode): string | undefined {
  if (!React.isValidElement<{ id?: unknown }>(children)) return undefined;
  const { id } = children.props;
  return typeof id === 'string' && id ? id : undefined;
}

function joinIds(...ids: (string | undefined)[]): string | undefined {
  return ids.filter(Boolean).join(' ') || undefined;
}

// Input · Textarea · NativeSelect · Select 열기 칸 공통 모양 (디자인 시스템 .sf-input). 높이는 버튼과 같은 44px (S15P31D110-344).
// 자리표시는 입력값(foreground)보다 한 단계 흐린 색(placeholder, 대비 4.5:1 이상)이라 예시가 입력한 값처럼 보이지 않는다.
// 포커스하면 칸 바깥에 띄운 선 대신 테두리 자리를 2px 파랑(테두리 + 안쪽 선)으로 바꾼다. 글 칸은 마우스로 눌러도
// :focus-visible이라 바깥 선이 기본 테두리와 따로 떠 보였다 (2026-11-12 민석, S15P31D110-380).
// 날짜 칸은 칸 안 달력 단추로 가도(:focus-within) 같은 자리를 파랑으로 둔다(안쪽 1px은 globals.css).
// 오류 칸은 빨간 두 겹(테두리 + 안쪽 1px)이고, 포커스하면 안쪽 선을 2px로 굵혀(3px 빨강) 평소와 구별한다. 커서가 없는
// Select 여는 칸 · DatePicker 단추도 키보드로 온 것이 보이게(WCAG 2.4.7, 파란 선과 빨간 선이 겹치지 않게 -327).
// 선은 outline-hidden으로 숨겨 평소엔 안 보이고, 고대비(강제 색) 모드에서는 투명 선이 시스템 색으로 보인다(그 모드는 그림자 · 테두리 색을 지운다)
const controlClassName =
  'min-h-11 w-full min-w-0 rounded-field border border-input bg-background px-3.5 py-2 text-body text-foreground transition-colors placeholder:text-placeholder focus-visible:border-ring focus-visible:inset-ring focus-visible:inset-ring-ring focus-visible:outline-hidden [&:is([type=date],[type=datetime-local],[type=month],[type=time],[type=week]):focus-within]:border-ring aria-invalid:border-danger aria-invalid:inset-ring aria-invalid:inset-ring-danger aria-invalid:focus-visible:border-danger aria-invalid:focus-visible:inset-ring-2 aria-invalid:focus-visible:inset-ring-danger disabled:cursor-not-allowed disabled:bg-disabled disabled:text-disabled-text [&[readonly]]:bg-secondary';

export { Field, controlClassName, useFieldControl, useFieldControlId };
