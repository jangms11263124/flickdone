import { describe, expect, it } from 'vitest';
import { ApiError, NETWORK_ERROR } from '@/lib/api/api-error';
import { reviewResolveFailure } from './review-resolve-error';

const fail = (
  status: number,
  code: string,
  details: Record<string, unknown> = {},
) => new ApiError(status, code, '서버 메시지', details);

describe('reviewResolveFailure', () => {
  it('다른 운영자가 먼저 처리한 409는 최신 상태를 불러오도록 표시한다', () => {
    const result = reviewResolveFailure(
      fail(409, 'REVIEW_ALREADY_RESOLVED'),
      'approve',
    );
    expect(result).toEqual({
      message:
        '다른 운영자가 이미 처리한 검토 건이에요. 최신 상태를 불러왔어요.',
      alreadyResolved: true,
      outdated: false,
    });
  });

  it('가격이 없는 품목 번호를 문구에 넣고 다시 조회하게 한다', () => {
    const result = reviewResolveFailure(
      fail(409, 'QUOTE_PRICE_REQUIRED', { itemNos: [2, 5] }),
      'approve',
    );
    expect(result.message).toContain('품목 2, 5에 가격이 없어');
    expect(result).toMatchObject({ alreadyResolved: false, outdated: true });
  });

  it('품목 번호를 모르면 일부 품목이라고 안내한다', () => {
    const result = reviewResolveFailure(
      fail(409, 'QUOTE_PRICE_REQUIRED'),
      'approve',
    );
    expect(result.message).toContain('일부 품목에 가격이 없어');
  });

  it('삭제된 파일(410)과 읽을 수 없는 파일(422)을 구분한다', () => {
    const deleted = reviewResolveFailure(
      fail(410, 'FILE_DELETED', { itemNo: 3 }),
      'approve',
    );
    const invalid = reviewResolveFailure(
      fail(422, 'FILE_INVALID', { itemNo: 4 }),
      'approve',
    );
    expect(deleted.message).toContain('품목 3의 원본 파일이 삭제돼');
    expect(invalid.message).toContain('품목 4의 파일을 읽을 수 없어');
    expect(deleted.outdated && invalid.outdated).toBe(true);
  });

  it('승인의 400은 비활성 재질·후공정 품목으로 풀고 반려의 400은 입력 오류로 푼다', () => {
    const error = fail(400, 'VALIDATION_FAILED', { itemNos: [1] });
    expect(reviewResolveFailure(error, 'approve').message).toContain(
      '품목 1의 재질 또는 후공정이 더 이상 쓸 수 없어',
    );
    expect(reviewResolveFailure(error, 'reject')).toEqual({
      message: '입력한 내용을 다시 확인해주세요.',
      alreadyResolved: false,
      outdated: false,
    });
    expect(
      reviewResolveFailure(fail(400, 'VALIDATION_FAILED'), 'approve').message,
    ).toBe('입력한 내용을 다시 확인해주세요.');
  });

  it('찾을 수 없음·권한·로그인 만료·요청 과다를 안내한다', () => {
    const message = (code: string, status: number) =>
      reviewResolveFailure(fail(status, code), 'reject').message;
    expect(message('NOT_FOUND', 404)).toContain('검토 건을 찾을 수 없어요');
    expect(message('FORBIDDEN', 403)).toContain('처리 권한이 없어요');
    expect(message('UNAUTHORIZED', 401)).toContain('로그인이 만료됐어요');
    expect(message('LOGIN_REQUIRED', 401)).toContain('로그인이 만료됐어요');
    expect(message('RATE_LIMITED', 429)).toContain('요청이 많아요');
  });

  it('네트워크 오류는 처리 여부를 확인하려고 화면을 다시 불러온다고 안내한다', () => {
    const result = reviewResolveFailure(fail(0, NETWORK_ERROR), 'approve');
    expect(result.message).toContain('서버에 연결할 수 없어요');
    expect(result.message).toContain(
      '처리됐는지 확인하려고 화면을 다시 불러올게요',
    );
    expect(result).toMatchObject({ alreadyResolved: false, outdated: true });
  });

  it('금지 키워드 검토 건의 승인·조정 거절(409)은 반려만 할 수 있다고 안내한다', () => {
    // details가 없고, 다시 시도해도 계속 실패하므로 다시 조회하지 않는다
    for (const action of ['approve', 'reject'] as const) {
      expect(
        reviewResolveFailure(
          fail(409, 'PROHIBITED_KEYWORD_REJECT_ONLY'),
          action,
        ),
      ).toEqual({
        message: '금지 키워드가 있는 견적이라 반려만 할 수 있어요.',
        alreadyResolved: false,
        outdated: false,
      });
    }
  });

  it('조정의 파일 오류는 조정할 수 없다고 안내하고 그 품목을 가리킨다', () => {
    const deleted = reviewResolveFailure(
      fail(410, 'FILE_DELETED', { itemNo: 3 }),
      'adjust',
    );
    expect(deleted.message).toContain(
      '품목 3의 원본 파일이 삭제돼 조정할 수 없어요',
    );
    expect(deleted.itemNos).toEqual([3]);
    const invalid = reviewResolveFailure(
      fail(422, 'FILE_INVALID', { itemNo: 4 }),
      'adjust',
    );
    expect(invalid.message).toContain(
      '품목 4의 파일을 읽을 수 없어 조정할 수 없어요',
    );
    expect(invalid.itemNos).toEqual([4]);
  });

  it('조정의 400은 분석 상태와 최신 정책을 다시 받게 한다', () => {
    const result = reviewResolveFailure(
      fail(400, 'VALIDATION_FAILED', { itemNo: 2 }),
      'adjust',
    );
    expect(result.message).toContain(
      '품목 2의 입력을 서버가 받아들이지 않았어요',
    );
    expect(result).toMatchObject({
      outdated: true,
      policyStale: true,
      itemNos: [2],
    });
    // 품목을 가리키지 않는 400은 입력 형식 오류다
    expect(
      reviewResolveFailure(fail(400, 'VALIDATION_FAILED'), 'adjust'),
    ).toEqual({
      message: '입력한 내용을 다시 확인해주세요.',
      alreadyResolved: false,
      outdated: false,
    });
  });

  it('재질과 후공정이 맞지 않으면 그 품목에서 후공정을 다시 고르게 한다', () => {
    const result = reviewResolveFailure(
      fail(400, 'MATERIAL_FINISH_INCOMPATIBLE', { itemNo: 1 }),
      'adjust',
    );
    expect(result.message).toContain('품목 1: 고른 재질에서 쓸 수 없는 후공정');
    expect(result).toMatchObject({ policyStale: true, itemNos: [1] });
  });

  it('분석 중(409)·INCH 변환 필요(409)·정책 없음(503)을 안내한다', () => {
    const notReady = reviewResolveFailure(
      fail(409, 'QUOTE_NOT_READY', { itemNos: [1, 2] }),
      'adjust',
    );
    expect(notReady.message).toContain(
      '품목 1, 2의 분석이 아직 끝나지 않았어요',
    );
    expect(notReady).toMatchObject({ outdated: true, itemNos: [1, 2] });
    const inch = reviewResolveFailure(
      fail(409, 'UNIT_CONVERSION_REQUIRED', { itemNo: 5 }),
      'adjust',
    );
    expect(inch.message).toContain(
      '품목 5는 INCH 파일인데 mm 출력용 파일이 없어',
    );
    expect(inch.itemNos).toEqual([5]);
    const policy = reviewResolveFailure(
      fail(503, 'POLICY_UNAVAILABLE'),
      'adjust',
    );
    expect(policy.message).toContain('활성 단가 정책이 없어 조정할 수 없어요');
    expect(policy.itemNos).toBeUndefined();
  });

  it('알 수 없는 오류는 서버 메시지를 보이지 않고 일반 문구를 쓴다', () => {
    const generic = '처리하지 못했어요. 잠시 후 다시 시도해주세요.';
    expect(
      reviewResolveFailure(fail(500, 'INTERNAL_ERROR'), 'approve').message,
    ).toBe(generic);
    expect(reviewResolveFailure(new Error('boom'), 'reject').message).toBe(
      generic,
    );
  });
});
