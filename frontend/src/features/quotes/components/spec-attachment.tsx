'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { MiddleTruncate } from '@/components/ui/middle-truncate';
import { cn } from '@/lib/utils';
import type { SpecAttachment as SpecState } from '../hooks/use-spec-attachment';
import { SPEC_ACCEPT, specParsedMessage } from '../utils/spec-file';

/** 처음부터 있는 알림 영역의 문구: 올리는 중 · 읽는 중, 끝나면 읽은 결과 */
function specStatusText({ upload, spec }: SpecState) {
  if (!upload) return specParsedMessage(spec);
  return upload.progress < 1 ? '사양서 올리는 중' : '사양서 붙이고 읽는 중';
}

/**
 * 02 미리보기 아래 줄 오른쪽의 사양서 첨부 (docs/screens.md 5장 63번, 2026-11-05 민석 안 A).
 * 붙이기 전에는 글자 버튼, 올리는 동안은 이름과 진행률, 붙인 뒤에는 이름과 빼기(X)를 같은 줄에 둔다.
 * 오류는 줄 아래에 빨간 문구로 두고, 다시 붙이기는 같은 버튼으로 한다
 */
export function SpecAttachment({
  state,
  onAttached,
  disabled = false,
}: Readonly<{
  state: SpecState;
  /** 붙였을 때. 서버가 사양서를 읽어 제작 조건에 넣은 뒤다 (2차 QA 39) */
  onAttached?: () => void;
  disabled?: boolean;
}>) {
  const input = useRef<HTMLInputElement>(null);
  const { spec, upload, removing, error } = state;
  // 붙이기 · 빼기를 누르면 그 버튼이 진행 표시 · 첨부 버튼으로 바뀌어 포커스를 잃는다.
  // 끝나서 줄이 자리를 잡으면 그 줄의 버튼(빼기 X · 첨부)으로 포커스를 돌려준다 (docs/ui-rules.md 10.2)
  const actionRef = useRef<HTMLButtonElement>(null);
  const focusAfter = useRef(false);
  let settled: 'attached' | 'empty' | null = null;
  if (!upload) settled = spec ? 'attached' : 'empty';
  useEffect(() => {
    if (settled === null || !focusAfter.current) return;
    focusAfter.current = false;
    const active = document.activeElement;
    if (!active || active === document.body) actionRef.current?.focus();
  }, [settled]);

  let body;
  if (upload) {
    const percent = Math.round(upload.progress * 100);
    body = (
      <SpecName name={upload.name}>
        {/* 퍼센트가 바뀔 때마다 읽히지 않게 글자는 숨기고, 올리기 · 붙이기가 바뀔 때만 읽는다 */}
        <span
          aria-hidden="true"
          className="shrink-0 text-label text-muted-foreground tabular-nums"
        >
          {upload.progress < 1 ? `올리는 중 ${percent}%` : '붙이는 중'}
        </span>
      </SpecName>
    );
  } else if (spec) {
    body = (
      <SpecName name={spec.name}>
        {/* 빼기는 덜 중요한 행동이라 평소에는 아이콘만 (docs/ui-rules.md 2.2) */}
        <Button
          ref={actionRef}
          variant="quiet"
          size="icon-sm"
          aria-label={`사양서 ${spec.name} 빼기`}
          onClick={() => {
            focusAfter.current = true;
            void state.remove();
          }}
          disabled={disabled || removing}
          className="shrink-0 focus-visible:bg-accent"
        >
          <X aria-hidden="true" />
        </Button>
      </SpecName>
    );
  } else {
    body = (
      <Button
        ref={actionRef}
        variant="quiet"
        size="xs"
        onClick={() => input.current?.click()}
        disabled={disabled}
        className="max-sm:px-2"
      >
        도면 · 사양서 첨부
      </Button>
    );
  }

  return (
    <>
      {/* 넓은 화면은 단위와 한 줄에 둔다. 붙인 사양서 이름이 길면 줄을 바꾸지 않고 가운데를 줄인다
          (줄이 바뀌면 아래 줄이 두 줄이 되어 3D 미리보기가 줄었다). 첨부 버튼은 줄이지 않는다 */}
      <div
        className={cn(
          'flex max-w-full items-center sm:ml-auto sm:grow sm:basis-0 sm:justify-end',
          spec || upload ? 'min-w-0' : 'sm:min-w-max',
        )}
      >
        {body}
      </div>
      {/* 처음부터 있는 알림 영역. 줄과 함께 새로 그리면 첫 문구를 놓친다 (docs/ui-rules.md 10.4) */}
      <output className="sr-only">{specStatusText(state)}</output>
      <input
        ref={input}
        type="file"
        accept={SPEC_ACCEPT}
        hidden
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (!file) return;
          focusAfter.current = true;
          void state.attach(file).then((attached) => {
            if (attached) onAttached?.();
          });
        }}
      />
      {error && (
        <p
          role="alert"
          className="basis-full pb-1 text-label text-danger sm:text-right"
        >
          {error}
        </p>
      )}
    </>
  );
}

/** '사양서 파일이름' + 오른쪽 덧붙임(진행률 · 빼기). 긴 이름은 가운데를 줄인다 (docs/ui-rules.md 4.2) */
function SpecName({
  name,
  children,
}: Readonly<{ name: string; children: ReactNode }>) {
  return (
    <div className="flex min-h-11 min-w-0 items-center gap-2">
      <span className="shrink-0 text-label text-muted-foreground">사양서</span>
      <span className="min-w-0 font-filename text-label font-semibold">
        <MiddleTruncate text={name} />
      </span>
      {children}
    </div>
  );
}
