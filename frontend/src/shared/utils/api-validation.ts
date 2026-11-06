import { isApiError } from '@/lib/api';

/** 400 VALIDATION_FAILED의 `details.fields[].path` (backend common/validation.ts). 그 밖의 오류는 빈 배열 */
export function invalidFields(error: unknown): string[] {
  if (!isApiError(error, 'VALIDATION_FAILED')) return [];
  const { fields } = error.details;
  if (!Array.isArray(fields)) return [];
  return fields.flatMap((field: unknown) =>
    typeof field === 'object' &&
    field !== null &&
    'path' in field &&
    typeof field.path === 'string'
      ? [field.path]
      : [],
  );
}
