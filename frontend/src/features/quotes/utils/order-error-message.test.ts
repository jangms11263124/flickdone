import { describe, expect, it } from 'vitest';
import { ApiError, NETWORK_ERROR } from '@/lib/api';
import { orderErrorMessage } from './order-error-message';

const nameOf = (itemNo: number) => (itemNo === 2 ? 'gear.stl' : undefined);
const fail = (status: number, code: string, details = {}) =>
  orderErrorMessage(new ApiError(status, code, '', details), nameOf);

describe('orderErrorMessage', () => {
  it('최소 주문 금액: 모자란 금액을 넣고 새 견적으로 안내한다', () => {
    expect(
      fail(409, 'MINIMUM_ORDER_NOT_MET', { total: 7200, shortfallKrw: 12800 }),
    ).toEqual({
      message:
        '최소 주문 금액까지 12,800원이 모자라요. 품목이나 수량을 늘려 새 견적을 받아 주세요.',
      canRetry: false,
      link: { href: '/quote/new', label: '새 견적 받기' },
    });
    expect(fail(409, 'MINIMUM_ORDER_NOT_MET').message).toBe(
      '최소 주문 금액이 안 돼요. 품목이나 수량을 늘려 새 견적을 받아 주세요.',
    );
  });

  it('리비전이 바뀌었거나 경고 확인이 빠지면 견적서로 돌아가게 안내한다 (링크는 돌아가기 버튼과 겹쳐 넣지 않음)', () => {
    expect(fail(409, 'QUOTE_REVISION_CHANGED')).toEqual({
      message:
        '견적 내용이 바뀌었어요. 견적서로 돌아가 바뀐 내용을 확인한 뒤 다시 주문해 주세요.',
      canRetry: false,
    });
    expect(
      fail(422, 'DFM_WARN_NOT_ACKNOWLEDGED', {
        items: [{ itemNo: 1, ruleCodes: ['MIN_WALL'] }],
      }),
    ).toEqual({
      message:
        '확인하지 않은 경고가 있어요. 견적서로 돌아가 경고를 다시 확인해 주세요.',
      canRetry: false,
    });
  });

  it('만료 · 이미 주문 · 파일 문제는 다시 눌러도 같아 잠근다', () => {
    expect(fail(410, 'QUOTE_EXPIRED')).toMatchObject({
      canRetry: false,
      link: { href: '/quote/new' },
    });
    expect(fail(409, 'QUOTE_NOT_PURCHASABLE')).toEqual({
      message: '이미 주문했거나 지금은 주문할 수 없는 견적이에요.',
      canRetry: false,
      link: { href: '/orders', label: '내 주문 보기' },
    });
    expect(fail(410, 'FILE_DELETED', { itemNo: 2 }).message).toBe(
      'gear.stl을 읽을 수 없어 주문할 수 없어요. 새 견적을 받아 주세요.',
    );
    expect(fail(409, 'UNIT_CONVERSION_REQUIRED', { itemNo: 2 })).toEqual({
      message:
        'gear.stl의 출력용 파일이 없어 지금은 주문할 수 없어요. 파일을 다시 분석해야 해요.',
      canRetry: false,
    });
  });

  it('처리 중 · 연결 실패 · 모르는 오류는 다시 시도를 안내한다', () => {
    expect(fail(409, 'IDEMPOTENCY_KEY_IN_PROGRESS')).toEqual({
      message: '주문을 처리하고 있어요. 잠시 후 다시 눌러 주세요.',
      canRetry: true,
    });
    expect(fail(0, NETWORK_ERROR)).toMatchObject({ canRetry: true });
    expect(fail(0, NETWORK_ERROR).link).toBeUndefined();
    expect(fail(500, 'INTERNAL_ERROR').canRetry).toBe(true);
    expect(orderErrorMessage(new Error('boom'), nameOf)).toEqual({
      message: '주문하지 못했어요. 잠시 후 다시 시도해 주세요.',
      canRetry: true,
    });
  });
});
