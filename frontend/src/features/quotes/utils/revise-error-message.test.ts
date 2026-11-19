import { describe, expect, it } from 'vitest';
import { ApiError, NETWORK_ERROR } from '@/lib/api';
import { dropsIdempotencyKey, reviseFailure } from './revise-error-message';

const names: Record<number, string> = { 2: 'gear_old.stl' };
const nameOf = (itemNo: number) => names[itemNo];
const error = (
  status: number,
  code: string,
  details: Record<string, unknown> = {},
) => new ApiError(status, code, '', details);

describe('reviseFailure (조건 바꾸기 저장 실패)', () => {
  it('확인이 필요하면 확인 창, 비회원 검토 대상이면 로그인', () => {
    expect(
      reviseFailure(error(409, 'REVIEW_CONFIRMATION_REQUIRED'), nameOf),
    ).toEqual({ kind: 'confirm', reasons: null });
    // 확인 창에 보일 사유는 details.reviewReasons에서 꺼낸다 (2026-11-19)
    expect(
      reviseFailure(
        error(409, 'REVIEW_CONFIRMATION_REQUIRED', {
          reviewReasons: [
            {
              code: 'MANUAL_PRICE_CHANGE',
              itemNo: null,
              ruleCode: null,
              threshold: null,
              limitKrw: null,
            },
          ],
        }),
        nameOf,
      ),
    ).toEqual({
      kind: 'confirm',
      reasons: [
        {
          code: 'MANUAL_PRICE_CHANGE',
          itemNo: null,
          ruleCode: null,
          threshold: null,
          limitKrw: null,
        },
      ],
    });
    expect(reviseFailure(error(401, 'LOGIN_REQUIRED'), nameOf)).toEqual({
      kind: 'login',
    });
  });

  it('만료는 새 견적 받기, 상태가 바뀌었거나 다른 차수가 생겼으면 다시 불러오기로 잠근다', () => {
    expect(reviseFailure(error(410, 'QUOTE_EXPIRED'), nameOf)).toEqual({
      kind: 'locked',
      lock: 'expired',
    });
    for (const code of [
      'QUOTE_NOT_EDITABLE',
      'QUOTE_REVISION_CHANGED',
      'NOT_FOUND',
    ]) {
      expect(reviseFailure(error(409, code), nameOf)).toEqual({
        kind: 'locked',
        lock: 'notEditable',
      });
    }
  });

  it('조건 오류는 그 품목 이름으로 알리고 그 품목을 가리킨다', () => {
    expect(
      reviseFailure(error(400, 'VALIDATION_FAILED', { itemNo: 2 }), nameOf),
    ).toEqual({
      kind: 'message',
      message: 'gear_old.stl의 조건을 다시 골라주세요.',
      itemNo: 2,
      canRetry: true,
    });
    expect(
      reviseFailure(
        error(400, 'MATERIAL_FINISH_INCOMPATIBLE', { itemNo: 2 }),
        nameOf,
      ),
    ).toEqual({
      kind: 'message',
      message: 'gear_old.stl: 고른 재질에는 쓸 수 없는 후처리가 있어요.',
      itemNo: 2,
      canRetry: true,
    });
    // 품목 파일을 읽을 수 없으면 다시 보내도 같아 잠근다
    expect(
      reviseFailure(error(410, 'FILE_DELETED', { itemNo: 2 }), nameOf),
    ).toEqual({
      kind: 'message',
      message: 'gear_old.stl을 읽을 수 없어요. 새 견적을 받아주세요.',
      itemNo: 2,
      canRetry: false,
    });
    // 품목을 모르면 '한 파일'
    expect(reviseFailure(error(400, 'VALIDATION_FAILED'), nameOf)).toEqual({
      kind: 'message',
      message: '한 파일의 조건을 다시 골라주세요.',
      itemNo: null,
      canRetry: true,
    });
  });

  it('처리 중 · 연결 실패 · 모르는 오류는 다시 시도하게 한다', () => {
    expect(
      reviseFailure(error(409, 'IDEMPOTENCY_KEY_IN_PROGRESS'), nameOf),
    ).toMatchObject({
      message: '견적을 받고 있어요. 잠시 후 다시 눌러주세요.',
    });
    expect(reviseFailure(error(0, NETWORK_ERROR), nameOf)).toMatchObject({
      message: '서버에 연결할 수 없어요. 연결을 확인하고 다시 시도해주세요.',
    });
    expect(reviseFailure(error(503, 'POLICY_UNAVAILABLE'), nameOf)).toEqual({
      kind: 'message',
      message: '견적을 받지 못했어요. 잠시 후 다시 시도해주세요.',
      itemNo: null,
      canRetry: true,
    });
    expect(reviseFailure(new Error('boom'), nameOf)).toMatchObject({
      kind: 'message',
    });
  });
});

describe('dropsIdempotencyKey', () => {
  it('서버가 거절했으면 새 키, 처리 중 · 확인 필요 · 연결 실패 · 5xx는 같은 키', () => {
    expect(dropsIdempotencyKey(error(400, 'VALIDATION_FAILED'))).toBe(true);
    expect(dropsIdempotencyKey(error(409, 'QUOTE_REVISION_CHANGED'))).toBe(
      true,
    );
    expect(dropsIdempotencyKey(error(409, 'IDEMPOTENCY_KEY_IN_PROGRESS'))).toBe(
      false,
    );
    expect(
      dropsIdempotencyKey(error(409, 'REVIEW_CONFIRMATION_REQUIRED')),
    ).toBe(false);
    expect(dropsIdempotencyKey(error(0, NETWORK_ERROR))).toBe(false);
    expect(dropsIdempotencyKey(error(503, 'POLICY_UNAVAILABLE'))).toBe(false);
  });
});
