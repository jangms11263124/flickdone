'use client';

import { useId } from 'react';
import { cn } from '@/lib/utils';

export type ModelExample = {
  label: string;
  text: string;
  /** 범위가 정해지지 않은 기능이라 이름 뒤에 '시험'을 붙인다 (계약 C6) */
  trial?: boolean;
};

/**
 * 다 만든 모양을 말로 고칠 때의 예시 (와이어프레임 GenResult "이런 것도 · 크기 바꾸기 · 구멍 뚫기 · 고리 크기").
 * 고리가 없는 모양이면 '고리 크기' 대신 '키링 고리 달기'를 둔다(EditUploaded와 같은 이름)
 */
export function modelExamples(keyring: boolean): ModelExample[] {
  return [
    { label: '크기 바꾸기', text: '가장 긴 변을 60mm로 바꿔줘' },
    { label: '구멍 뚫기', text: '윗면 가운데에 지름 5mm 구멍을 뚫어줘' },
    keyring
      ? { label: '고리 크기', text: '고리 구멍을 5mm로 키워줘' }
      : { label: '키링 고리 달기', text: '윗면에 키링 고리를 달아줘' },
  ];
}

/**
 * 올린 파일을 말로 고칠 때의 예시 (와이어프레임 EditUploaded "이런 것도 · 크기 바꾸기 · 키링 고리 달기 · 모양 바꾸기 · 시험").
 * 색 없는 STL · OBJ의 형태 편집은 범위가 정해질 때까지(계약 C6) '시험'을 붙인다.
 * 고른 수정에 이미 고리가 있으면 '키링 고리 달기' 대신 '고리 크기'를 둔다(말로 만들기와 같게)
 */
export function uploadedExamples(keyring: boolean): ModelExample[] {
  return [
    { label: '크기 바꾸기', text: '높이를 40mm로 바꿔줘' },
    keyring
      ? { label: '고리 크기', text: '고리 구멍을 5mm로 키워줘' }
      : { label: '키링 고리 달기', text: '윗면에 키링 고리를 달아줘' },
    { label: '모양 바꾸기', text: '모서리를 둥글게 다듬어줘', trial: true },
  ];
}

/**
 * 누르면 입력창을 예시 글로 채우는 칩 (보내지는 않는다). 입력창은 02 공통 부품이라 onPick으로 글만 넘긴다.
 * 02 공통 예시 칩(components/chat, S15P31D110-229)이 머지되면 그것으로 바꾼다 (S15P31D110-236)
 */
export function GenExampleChips({
  examples,
  onPick,
  disabled = false,
  className,
}: Readonly<{
  examples: readonly ModelExample[];
  onPick: (text: string) => void;
  disabled?: boolean;
  className?: string;
}>) {
  const labelId = useId();
  return (
    <div
      role="group"
      aria-labelledby={labelId}
      className={cn('flex flex-wrap items-center gap-2', className)}
    >
      <span id={labelId} className="text-caption text-muted-foreground">
        이런 것도
      </span>
      {examples.map((example) => (
        <button
          key={example.label}
          type="button"
          disabled={disabled}
          onClick={() => onPick(example.text)}
          className="inline-flex min-h-11 items-center rounded-button border border-input bg-background px-3.5 text-label transition-colors hover:bg-secondary focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60"
        >
          {example.label}
          {example.trial && (
            <span className="text-muted-foreground">&nbsp;· 시험</span>
          )}
        </button>
      ))}
    </div>
  );
}
