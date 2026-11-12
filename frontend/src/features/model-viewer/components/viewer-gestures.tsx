'use client';

import { createContext, useContext } from 'react';

/**
 * 3D 미리보기 조작 방식 (S15P31D110-326).
 * - page(기본, 고객 화면): 3D 위에서도 페이지 스크롤을 막지 않는다. 휴대폰은 한 손가락이 화면 내리기, 두 손가락이 돌리기 · 확대.
 *   데스크톱은 그냥 휠이 페이지 스크롤이고 Ctrl(⌘)+휠 · 터치패드 벌리기로 확대한다. 휴대폰 높이는 256px
 * - viewer(운영자 검토 화면): 이전 그대로. 한 손가락 회전, 휠 확대, 휴대폰 높이 320px
 */
export type ViewerGestures = 'page' | 'viewer';

const ViewerGesturesContext = createContext<ViewerGestures>('page');

export const ViewerGesturesProvider = ViewerGesturesContext.Provider;

export function useViewerGestures() {
  return useContext(ViewerGesturesContext);
}
