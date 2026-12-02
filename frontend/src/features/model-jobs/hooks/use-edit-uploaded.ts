'use client';

import { useState } from 'react';
import { keyringKind } from '../utils/model-versions';
import { appendsToText, useTextToModel } from './use-text-to-model';

/**
 * 올린 파일을 말로 고치는 흐름 (S15P31D110-235, 와이어프레임 EditUploaded). 말로 만들기 흐름(useTextToModel)을 그대로 쓰고
 * 모양 순서 앞에 원본을 둔다: selected · select는 0번이 원본, n번이 수정 n(versions[n - 1])이다.
 * - 정밀 편집은 확인 카드 없이 바로 접수한다(preciseWithoutConfirm). 접수가 안 되거나 수치로 실패하면 수치 고치기 카드(preciseValues)
 * - 원본을 고르고 입력창에 쓰면 원본을 고친다(sourceFileId). 수정을 고르고 쓰면 그 수정을 고친다(sourceJobId, 계약 8.2 · -178)
 * - 이력 고르기는 원본과 가장 최근 수정 둘만 (말로 만들기와 같게, 2026-11-04 민석). 새 수정이 생기면 그 수정을 보인다
 */
export function useEditUploaded({ sourceFileId }: { sourceFileId: string }) {
  const flow = useTextToModel({ sourceFileId, preciseWithoutConfirm: true });
  const count = flow.versions.length;
  const [onOriginal, setOnOriginal] = useState(false);
  // 새 수정을 다 만들면 원본을 보고 있었어도 그 수정으로 옮긴다 (렌더 중 상태 맞추기)
  const [seen, setSeen] = useState(count);
  if (seen !== count) {
    setSeen(count);
    setOnOriginal(false);
  }
  const original = count === 0 || onOriginal;
  const selected = original ? 0 : flow.selected + 1;

  /** 고른 모양을 고친다: 원본이면 올린 파일, 수정이면 그 수정 */
  const edit = (text: string) =>
    original ? flow.interpret(text) : flow.edit(text);

  return {
    ...flow,
    /** 고른 모양. 0은 원본, n은 수정 n */
    selected,
    /** 원본(0)이나 가장 최근 수정(count)만 고른다 (EditUploadedStage 이력 고르기 두 칸과 같게) */
    select(index: number) {
      if (count === 0) return;
      if (index === 0) {
        setOnOriginal(true);
      } else if (index === count) {
        setOnOriginal(false);
        flow.select(count - 1);
      }
    },
    /** 고른 수정의 키링 종류 (예시 칩 uploadedExamples). 원본은 모른다(null) */
    keyring: original ? null : keyringKind(flow.versions, flow.selected),
    edit,
    /**
     * 입력창에 쓴 글을 보낸다(02 입력창, S15P31D110-236): 확인 · 되물음 단계면 처음 글에 덧붙이고,
     * 그 밖이면(색 요청 같은 하지 않는 요청 뒤 포함) 고른 모양을 고친다
     */
    send(text: string): Promise<boolean> {
      if (appendsToText(flow.state)) return flow.appendText(text);
      return edit(text);
    },
  };
}

export type EditUploaded = ReturnType<typeof useEditUploaded>;
