import { HttpStatus, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { ApiError, toErrorResponse } from './api-error';
import { requestHash } from './idempotency.service';
import { parseBody } from './validation';

describe('에러 응답 형식', () => {
  it('ApiError는 코드·메시지·details를 그대로 담는다', () => {
    const err = new ApiError(
      HttpStatus.CONFLICT,
      'MINIMUM_ORDER_NOT_MET',
      '최소 주문 금액 미달',
      {
        shortfallKrw: 12800,
      },
    );
    expect(toErrorResponse(err)).toEqual({
      status: 409,
      body: {
        error: {
          code: 'MINIMUM_ORDER_NOT_MET',
          message: '최소 주문 금액 미달',
          details: { shortfallKrw: 12800 },
        },
      },
    });
  });

  it('Nest 예외는 상태에 맞는 코드로, 알 수 없는 오류는 내용을 숨긴 500으로', () => {
    expect(
      toErrorResponse(new NotFoundException('Cannot GET /x')).body.error.code,
    ).toBe('NOT_FOUND');
    expect(
      toErrorResponse({ status: 413, type: 'entity.too.large' }).status,
    ).toBe(413);
    const internal = toErrorResponse(new Error('password=secret'));
    expect(internal.status).toBe(500);
    expect(internal.body.error).toEqual({
      code: 'INTERNAL_ERROR',
      message: '서버 오류가 발생했습니다',
      details: {},
    });
  });
});

describe('요청 검증', () => {
  const schema = z.object({
    quoteNo: z.string(),
    items: z.array(z.object({ quantity: z.int().min(1) })),
  });

  it('통과하면 파싱한 값을 돌려준다', () => {
    expect(
      parseBody(schema, { quoteNo: 'Q-1', items: [{ quantity: 2 }] }),
    ).toEqual({
      quoteNo: 'Q-1',
      items: [{ quantity: 2 }],
    });
  });

  it('실패하면 400 VALIDATION_FAILED + 필드 경로, 멱등성 키에 저장 가능', () => {
    let caught: unknown;
    try {
      parseBody(schema, { quoteNo: 1, items: [{ quantity: 0 }] });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ApiError);
    const err = caught as ApiError;
    expect([err.status, err.code, err.replayable]).toEqual([
      400,
      'VALIDATION_FAILED',
      true,
    ]);
    const fields = (err.details.fields as { path: string }[]).map(
      (f) => f.path,
    );
    expect(fields).toEqual(['quoteNo', 'items.0.quantity']);
  });
});

describe('멱등성 요청 해시', () => {
  it('본문 키 순서가 달라도 같고, 메서드·경로·값이 다르면 다르다', () => {
    const a = requestHash('post', '/api/v1/orders', {
      quoteNo: 'Q-1',
      revisionNo: 1,
    });
    expect(
      requestHash('POST', '/api/v1/orders', { revisionNo: 1, quoteNo: 'Q-1' }),
    ).toBe(a);
    expect(
      requestHash('POST', '/api/v1/orders', { quoteNo: 'Q-1', revisionNo: 2 }),
    ).not.toBe(a);
    expect(
      requestHash('POST', '/api/v1/other', { quoteNo: 'Q-1', revisionNo: 1 }),
    ).not.toBe(a);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });
});
