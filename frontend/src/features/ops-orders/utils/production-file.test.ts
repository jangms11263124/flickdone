import { describe, expect, it } from 'vitest';
import { ApiError, NETWORK_ERROR } from '@/lib/api/api-error';
import {
  canDownloadProductionFile,
  productionFileFailure,
} from './production-file';

describe('canDownloadProductionFile', () => {
  it.each([
    ['QUEUED', true],
    ['PRINTING', true],
    ['COMPLETED', true],
    ['RECEIVED', false],
    ['REVIEWING', false],
    ['SHIPPED', false],
    ['CANCELLED', false],
    ['REJECTED', false],
  ] as const)('%s 주문은 %s', (status, expected) => {
    expect(canDownloadProductionFile({ status })).toBe(expected);
  });
});

describe('productionFileFailure', () => {
  const failure = (status: number, code: string) =>
    productionFileFailure(new ApiError(status, code, '서버 문구'));

  it('제작 단계가 아닌 주문(409)은 주문을 다시 받게 한다', () => {
    const result = failure(409, 'ORDER_NOT_IN_PRODUCTION');
    expect(result.outdated).toBe(true);
    expect(result.message).toContain('제작 대기 · 제작 중 · 제작 완료');
    expect(result.message).toContain('최신 내용을 불러왔어요.');
  });

  it('주문이나 품목이 없으면(404) 주문을 다시 받게 한다', () => {
    expect(failure(404, 'NOT_FOUND')).toMatchObject({ outdated: true });
  });

  it('inch 파일에 mm 출력용 파일이 없으면 원본으로 대신 받을 수 없다고 알린다', () => {
    const result = failure(409, 'UNIT_CONVERSION_REQUIRED');
    expect(result.outdated).toBe(false);
    expect(result.message).toContain('원본으로 대신 받을 수 없어요');
  });

  it.each([
    [410, 'FILE_DELETED', '원본 파일이 삭제돼'],
    [503, 'STORAGE_UNAVAILABLE', '파일 저장소에 연결할 수 없어요'],
    [403, 'FORBIDDEN', '권한이 없어요'],
    [401, 'LOGIN_REQUIRED', '로그인이 끝났어요'],
    [401, 'UNAUTHORIZED', '로그인이 끝났어요'],
  ])('%i %s는 주문을 다시 받지 않고 까닭만 알린다', (status, code, text) => {
    const result = failure(status, code);
    expect(result.outdated).toBe(false);
    expect(result.message).toContain(text);
  });

  it('연결 오류와 알 수 없는 오류는 다시 받으라고 알린다', () => {
    for (const error of [
      new ApiError(0, NETWORK_ERROR, '서버에 연결할 수 없습니다.'),
      new ApiError(500, 'INTERNAL', 'x'),
      new Error('x'),
    ]) {
      expect(productionFileFailure(error)).toEqual({
        message: '출력용 파일을 받지 못했어요. 잠시 후 다시 받아주세요.',
        outdated: false,
      });
    }
  });

  it('서버 message는 화면에 쓰지 않는다', () => {
    expect(failure(409, 'ORDER_NOT_IN_PRODUCTION').message).not.toContain(
      '서버 문구',
    );
  });
});
