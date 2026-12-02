import { describe, expect, it } from 'vitest';
import { ApiError, NETWORK_ERROR } from '@/lib/api/api-error';
import { ORDER_PDF_ERROR_MESSAGE, orderPdfError } from './order-pdf';

/** 기본 sort()와 같은 UTF-16 코드 단위 순서 (Sonar S2871: 비교 함수를 드러낸다) */
const byCodeUnit = (a: string, b: string) => (a < b ? -1 : Number(a > b));

describe('orderPdfError', () => {
  it.each([
    [401, 'login'],
    [403, 'forbidden'],
    [404, 'notFound'],
    [500, 'failed'],
    [409, 'failed'],
  ])('API %i 응답은 %s', (status, expected) => {
    expect(orderPdfError(new ApiError(status, 'ANY', '서버 문구'))).toBe(
      expected,
    );
  });

  it('연결 오류와 알 수 없는 오류는 failed', () => {
    expect(
      orderPdfError(
        new ApiError(0, NETWORK_ERROR, '서버에 연결할 수 없습니다.'),
      ),
    ).toBe('failed');
    expect(orderPdfError(new Error('x'))).toBe('failed');
  });

  it('화면 문구는 서버 message가 아니라 코드별로 정해져 있다', () => {
    expect(Object.keys(ORDER_PDF_ERROR_MESSAGE).sort(byCodeUnit)).toEqual([
      'failed',
      'forbidden',
      'login',
      'notFound',
    ]);
  });
});
