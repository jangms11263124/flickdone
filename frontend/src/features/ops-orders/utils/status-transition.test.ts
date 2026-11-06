import { describe, expect, it } from 'vitest';
import type { OrderDetail } from '@/features/orders/api/order-detail-api';
import { alreadyDone, copyFor, transitionOffer } from './status-transition';

const NO_REMAKE: OrderDetail['remakeCharge'] = {
  totalKrw: 0,
  vatKrw: 0,
  paidKrw: 0,
  pending: false,
  dueDate: null,
};
const PENDING_REMAKE: OrderDetail['remakeCharge'] = {
  totalKrw: 100_000,
  vatKrw: 10_000,
  paidKrw: 0,
  pending: true,
  dueDate: '2026-11-20',
};
const offer = (
  status: OrderDetail['status'],
  paymentStatus: OrderDetail['paymentStatus'] = 'PAID',
  remakeCharge = NO_REMAKE,
) => transitionOffer({ status, paymentStatus, remakeCharge });

describe('운영자가 할 수 있는 다음 한 단계', () => {
  it('접수 주문은 결제 여부와 상관없이 검토 시작이다', () => {
    for (const paymentStatus of ['UNPAID', 'PAID'] as const) {
      expect(offer('RECEIVED', paymentStatus)).toEqual({
        kind: 'ready',
        copy: expect.objectContaining({ to: 'REVIEWING', from: 'RECEIVED' }),
      });
    }
  });

  it('확인 중 주문은 결제 완료일 때만 제작 대기로 전환할 수 있다', () => {
    expect(offer('REVIEWING', 'PAID')).toEqual({
      kind: 'ready',
      copy: expect.objectContaining({ to: 'QUEUED', from: 'REVIEWING' }),
    });
    for (const paymentStatus of [
      'UNPAID',
      'REFUND_REQUESTED',
      'REFUNDED',
    ] as const) {
      expect(offer('REVIEWING', paymentStatus)).toMatchObject({
        kind: 'blocked',
        copy: { to: 'QUEUED' },
      });
    }
  });

  it('제작 대기 주문은 출력 시작이다. 재제작 추가 청구가 미납이면 이유만 안내한다', () => {
    expect(offer('QUEUED')).toEqual({
      kind: 'ready',
      copy: expect.objectContaining({ to: 'PRINTING', from: 'QUEUED' }),
    });
    expect(offer('QUEUED', 'PAID', PENDING_REMAKE)).toEqual({
      kind: 'blocked',
      copy: expect.objectContaining({ to: 'PRINTING' }),
      reason: '재제작 추가 청구의 입금이 확인된 뒤 출력할 수 있어요.',
    });
  });

  it('제작 중은 제작 완료, 제작 완료는 출고다. 재제작 청구 미납은 이 두 단계를 막지 않는다', () => {
    expect(offer('PRINTING', 'PAID', PENDING_REMAKE)).toEqual({
      kind: 'ready',
      copy: expect.objectContaining({ to: 'COMPLETED', from: 'PRINTING' }),
    });
    expect(offer('COMPLETED', 'PAID', PENDING_REMAKE)).toEqual({
      kind: 'ready',
      copy: expect.objectContaining({ to: 'SHIPPED', from: 'COMPLETED' }),
    });
  });

  it.each(['SHIPPED', 'CANCELLED', 'REJECTED'] as const)(
    '%s 주문에는 보낼 전이가 없다',
    (status) => {
      expect(offer(status)).toBeNull();
    },
  );

  it('어느 상태에서도 한 단계 건너뛰는 전이는 주지 않는다', () => {
    const from = ['RECEIVED', 'REVIEWING', 'QUEUED', 'PRINTING', 'COMPLETED'];
    const next = ['REVIEWING', 'QUEUED', 'PRINTING', 'COMPLETED', 'SHIPPED'];
    from.forEach((status, index) => {
      const result = offer(status as OrderDetail['status']);
      expect(result?.copy.to).toBe(next[index]);
      expect(result?.copy.from).toBe(status);
    });
  });

  it('문구는 한글 이름과 코드를 함께 쓴다', () => {
    expect(copyFor('REVIEWING').dialogDescription).toContain(
      '접수(RECEIVED)에서 확인 중(REVIEWING)으로',
    );
    expect(copyFor('QUEUED').dialogDescription).toContain(
      '확인 중(REVIEWING)에서 제작 대기(QUEUED)로',
    );
    expect(copyFor('PRINTING').dialogDescription).toContain(
      '제작 대기(QUEUED)에서 제작 중(PRINTING)으로',
    );
    expect(copyFor('COMPLETED').dialogDescription).toContain(
      '제작 중(PRINTING)에서 제작 완료(COMPLETED)로',
    );
    expect(copyFor('SHIPPED').dialogDescription).toContain(
      '제작 완료(COMPLETED)에서 출고(SHIPPED)로',
    );
    expect(alreadyDone('QUEUED')).toBe(
      '이미 제작 대기(QUEUED) 상태예요. 최신 내용을 불러왔어요.',
    );
  });

  it('출력 시작 확인에는 취소할 수 없게 된다는 경고가, 출고 확인에는 더 바꿀 수 없다는 경고가 있다', () => {
    expect(copyFor('PRINTING').dialogDescription).toContain(
      '더 이상 취소할 수 없어요',
    );
    expect(copyFor('SHIPPED').dialogDescription).toContain(
      '더 이상 상태를 바꿀 수 없어요',
    );
  });
});
