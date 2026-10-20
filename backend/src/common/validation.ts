import { HttpStatus, type PipeTransform } from '@nestjs/common';
import type { z } from 'zod';
import { ApiError } from './api-error';

/**
 * 요청 본문을 zod 스키마로 검증한다. 실패하면 `400 VALIDATION_FAILED`, `details.fields`에 필드별 사유.
 * 멱등성 키를 쓰는 요청은 키 확인 뒤에 검증해야 하므로(docs/api.md 0장 처리 순서) 업무 함수 안에서 직접 부른다.
 */
export function parseBody<S extends z.ZodType>(
  schema: S,
  input: unknown,
): z.infer<S> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  throw new ApiError(
    HttpStatus.BAD_REQUEST,
    'VALIDATION_FAILED',
    '요청 형식이 올바르지 않습니다',
    {
      fields: result.error.issues.map((issue) => ({
        path: issue.path.map(String).join('.'),
        reason: issue.message,
      })),
    },
    true,
  );
}

/** 멱등성 키가 없는 요청용: `@Body(new ZodBody(schema))` */
export class ZodBody<S extends z.ZodType> implements PipeTransform {
  constructor(private readonly schema: S) {}

  transform(value: unknown): z.infer<S> {
    return parseBody(this.schema, value);
  }
}
