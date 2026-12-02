'use client';

import { Segmented } from './segmented';

/**
 * 이력 고르기 (와이어프레임 EditUploaded 뷰어 아래 '원본 · 수정 1'). 고른 모양을 모델 칸에 띄운다.
 * 이름 목록만 받아 말로 만들기(처음 모양 · 최근 수정)와 올린 파일 고치기(원본 · 최근 수정, S15P31D110-235)가 같이 쓴다.
 * 무엇을 고쳤는지(구멍 5mm 등)는 붙이지 않고 이름만 쓴다 (2026-11-04 민석)
 */
export function VersionPicker({
  labels,
  selected,
  onSelect,
  disabled = false,
}: Readonly<{
  /** 순서대로 모양 이름. 0번이 처음 모양(또는 원본) */
  labels: readonly string[];
  selected: number;
  onSelect: (index: number) => void;
  disabled?: boolean;
}>) {
  return (
    <Segmented
      legend="모양 고르기"
      options={labels.map((label, index) => ({ value: String(index), label }))}
      value={String(selected)}
      onValueChange={(value) => onSelect(Number(value))}
      disabled={disabled}
    />
  );
}
