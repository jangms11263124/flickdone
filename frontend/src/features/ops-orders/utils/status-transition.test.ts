import { describe, expect, it } from 'vitest';
import { alreadyDone, copyFor, transitionOffer } from './status-transition';

describe('운영자가 할 수 있는 다음 한 단계', () => {
  it('접수 주문은 결제 여부와 상관없이 검토 시작이다', () => {
    for (const paymentStatus of ['UNPAID', 'PAID'] as const) {
      expect(transitionOffer({ status: 'RECEIVED', paymentStatus })).toEqual({
        kind: 'ready',
        copy: expect.objectContaining({ to: 'REVIEWING' }),
      });
    }
  });

  it('확인 중 주문은 결제 완료일 때만 제작 대기로 전환할 수 있다', () => {
    expect(
      transitionOffer({ status: 'REVIEWING', paymentStatus: 'PAID' }),
    ).toEqual({
      kind: 'ready',
      copy: expect.objectContaining({ to: 'QUEUED' }),
    });
    for (const paymentStatus of [
      'UNPAID',
      'REFUND_REQUESTED',
      'REFUNDED',
    ] as const) {
      expect(
        transitionOffer({ status: 'REVIEWING', paymentStatus }),
      ).toMatchObject({ kind: 'blocked', copy: { to: 'QUEUED' } });
    }
  });

  it.each([
    'QUEUED',
    'PRINTING',
    'COMPLETED',
    'SHIPPED',
    'CANCELLED',
    'REJECTED',
  ] as const)('%s 이후에는 이 화면이 보낼 전이가 없다', (status) => {
    expect(transitionOffer({ status, paymentStatus: 'PAID' })).toBeNull();
  });

  it('문구는 운영자 상태 이름을 쓴다', () => {
    expect(copyFor('REVIEWING').dialogDescription).toContain(
      '접수(RECEIVED)에서 확인 중(REVIEWING)으로',
    );
    expect(copyFor('QUEUED').dialogDescription).toContain(
      '확인 중(REVIEWING)에서 제작 대기(QUEUED)로',
    );
    expect(alreadyDone('QUEUED')).toBe(
      '이미 제작 대기(QUEUED) 상태예요. 최신 내용을 불러왔어요.',
    );
  });
});
