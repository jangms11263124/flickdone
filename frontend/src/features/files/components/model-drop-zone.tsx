'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { LengthUnit } from '../utils/model-file';

const UNITS: { value: LengthUnit; label: string }[] = [
  { value: 'MM', label: 'mm' },
  { value: 'INCH', label: 'inch' },
];

type ModelDropZoneProps = {
  unit: LengthUnit;
  onUnitChange: (unit: LengthUnit) => void;
  onFiles: (files: File[]) => void;
  disabled?: boolean;
  className?: string;
};

/**
 * 3D 모델 끌어다 놓기 + 파일 선택 + 단위 고르기 (와이어프레임 02 빈 상태).
 * 끌어다 놓기는 마우스 전용이라 같은 일을 "파일 선택" 버튼으로도 한다 (14 접근성 규칙 1)
 */
export function ModelDropZone({
  unit,
  onUnitChange,
  onFiles,
  disabled = false,
  className,
}: Readonly<ModelDropZoneProps>) {
  const inputRef = useRef<HTMLInputElement>(null);
  const zoneRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const hintId = useId();
  // 같은 화면에 이 컴포넌트나 다른 단위 라디오가 있어도 그룹이 섞이지 않게 name을 따로 만든다
  const unitName = useId();

  // 영역 밖에서는 놓을 수 없다는 커서를 보이고, 브라우저가 파일을 열며 화면을 떠나지 않게 막는다 (올리던 파일이 사라짐)
  useEffect(() => {
    const block = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      const inside =
        event.target instanceof Node && zoneRef.current?.contains(event.target);
      if (!inside) event.dataTransfer.dropEffect = 'none';
    };
    window.addEventListener('dragover', block);
    window.addEventListener('drop', block);
    return () => {
      window.removeEventListener('dragover', block);
      window.removeEventListener('drop', block);
    };
  }, []);

  const pick = (list: FileList | null) => {
    if (disabled || !list || list.length === 0) return;
    onFiles(Array.from(list));
  };

  return (
    <div
      ref={zoneRef}
      data-dragging={dragging || undefined}
      onDragEnter={(event) => {
        event.preventDefault();
        if (!disabled) setDragging(true);
      }}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setDragging(false);
        }
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        pick(event.dataTransfer.files);
      }}
      className={cn(
        'grid justify-items-center gap-4 rounded-stage border-2 border-dashed border-input px-6 py-10 text-center transition-colors',
        'data-dragging:border-primary data-dragging:bg-info-bg',
        disabled && 'opacity-60',
        className,
      )}
    >
      <Upload className="size-8 text-muted-foreground" aria-hidden="true" />
      <div className="grid gap-1">
        <p className="text-title font-semibold">
          파일을 여기로 끌어다 놓으세요.
        </p>
        <p id={hintId} className="text-label text-muted-foreground">
          STL · OBJ / 파일당 최대 100MB / 여러 파일 가능
        </p>
      </div>

      <fieldset className="flex items-center gap-4" disabled={disabled}>
        <legend className="sr-only">단위</legend>
        <span aria-hidden="true" className="text-label text-muted-foreground">
          단위
        </span>
        {UNITS.map((option) => (
          <label
            key={option.value}
            className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-label"
          >
            <input
              type="radio"
              name={unitName}
              value={option.value}
              checked={unit === option.value}
              onChange={() => onUnitChange(option.value)}
              className="size-4 accent-primary"
            />
            {option.label}
          </label>
        ))}
      </fieldset>

      <Button
        variant="primary"
        disabled={disabled}
        aria-describedby={hintId}
        onClick={() => inputRef.current?.click()}
      >
        파일 선택
      </Button>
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
  );
}
