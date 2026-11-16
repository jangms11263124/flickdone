'use client';

import { createContext } from 'react';

/** 별도 전시 테마가 있을 때만 지정한다. 기본 뷰어는 서비스 테마를 따른다. */
export const ViewerPaletteContext = createContext<{
  'viewer-model': string;
  'viewer-grid-major': string;
  'viewer-grid-minor': string;
} | null>(null);
