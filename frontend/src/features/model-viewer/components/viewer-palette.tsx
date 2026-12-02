'use client';

import { createContext } from 'react';
import tokens from '@/styles/tokens.json';

/** 제작 조건에서 선택한 재질. 색상은 실제 출력색 보증이 아닌 화면 구분용이다. */
export const ViewerMaterialContext = createContext<string | null>(null);

export const VIEWER_MATERIALS: Record<
  string,
  { color: string; opacity?: number }
> = tokens.viewer.materials;

/** 별도 전시 테마가 있을 때만 지정한다. 기본 뷰어는 서비스 테마를 따른다. */
export const ViewerPaletteContext = createContext<{
  'viewer-model': string;
  'viewer-grid-major': string;
  'viewer-grid-minor': string;
} | null>(null);
