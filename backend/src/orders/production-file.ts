import { HttpStatus } from '@nestjs/common';
import { ApiError } from '../common/api-error';
import type { lengthUnit } from '../db/schema';

/** 실제로 출력할 객체: mm 출력용 파일 또는 원본 */
export type ProductionFile = { source: 'OUTPUT' | 'ORIGINAL'; key: string };

/**
 * 출력 파일 규칙 (ERD 6.4). mm 출력용 파일이 있으면 그것, 없으면 단위가 MM인 원본, 둘 다 아니면 null.
 * 주문 생성(구매할 수 있는지)과 출력용 파일 API가 같이 쓴다. 원본 키가 없으면(410) 부른 쪽이 먼저 막는다
 */
export function resolveProductionFile(file: {
  unit: (typeof lengthUnit.enumValues)[number];
  storageKey: string;
  outputStorageKey: string | null | undefined;
}): ProductionFile | null {
  if (file.outputStorageKey)
    return { source: 'OUTPUT', key: file.outputStorageKey };
  return file.unit === 'MM'
    ? { source: 'ORIGINAL', key: file.storageKey }
    : null;
}

export const unitConversionRequired = (details: Record<string, unknown> = {}) =>
  new ApiError(
    HttpStatus.CONFLICT,
    'UNIT_CONVERSION_REQUIRED',
    '밀리미터 단위 출력 파일이 필요합니다',
    details,
  );
