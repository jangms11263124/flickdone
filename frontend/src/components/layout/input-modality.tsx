'use client';

import { useEffect } from 'react';

/** 마지막 입력 수단. `<html data-input>`에 둔다 */
export type InputModality = 'pointer' | 'keyboard';

/**
 * 마지막 입력이 마우스 · 터치인지 키보드인지 `<html data-input>`에 적는다 (docs/ui-rules.md 10.1).
 * 브라우저는 스크립트로 옮긴 포커스(확인 창을 열 때 '취소', 처리 중에 잠겼다 풀린 버튼, 409 뒤 '닫기')에도
 * 키보드 포커스 선을 그려, 마우스로 누른 글자 버튼에 테두리가 생긴 것처럼 보였다.
 * globals.css가 `data-input="pointer"`일 때 버튼 · 링크의 선만 숨긴다. 키를 누르면 바로 keyboard로 돌아가 Tab 이동에는 선이 그대로 보인다
 */
export function installInputModality(doc: Document): () => void {
  const root = doc.documentElement;
  const set = (value: InputModality) => {
    if (root.dataset.input !== value) root.dataset.input = value;
  };
  const onPointer = () => set('pointer');
  const onKey = (event: KeyboardEvent) => {
    // 수정 키만 누른 것(Ctrl+클릭 등)은 키보드로 옮긴 것이 아니다
    if (['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return;
    set('keyboard');
  };
  // 캡처 단계에서 받아 포커스가 옮겨지기 전에 값이 바뀐다
  doc.addEventListener('pointerdown', onPointer, true);
  doc.addEventListener('keydown', onKey, true);
  return () => {
    doc.removeEventListener('pointerdown', onPointer, true);
    doc.removeEventListener('keydown', onKey, true);
    delete root.dataset.input;
  };
}

export function InputModalitySync() {
  useEffect(() => installInputModality(document), []);
  return null;
}
