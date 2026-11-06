import { mesDecision } from './order-mes.policy';

/** api.md 7장 MES 요청 판정표 6줄 × (이름 / 이르지 않음) */
describe('MES 요청 판정표 (mesDecision)', () => {
  it.each([
    ['되돌림 RECEIVED', 'PRINTING', 'RECEIVED', 'INVALID', 'INVALID'],
    ['되돌림 REVIEWING', 'COMPLETED', 'REVIEWING', 'INVALID', 'INVALID'],
    ['되돌림 QUEUED', 'PRINTING', 'QUEUED', 'INVALID', 'INVALID'],
    ['앞 상태', 'COMPLETED', 'PRINTING', 'INVALID', 'INVALID'],
    [
      '끝난 상태(출고)에서 다른 상태',
      'SHIPPED',
      'COMPLETED',
      'INVALID',
      'INVALID',
    ],
    [
      '끝난 상태(취소)에서 다른 상태',
      'CANCELLED',
      'PRINTING',
      'INVALID',
      'INVALID',
    ],
    [
      '끝난 상태(반려)에서 다른 상태',
      'REJECTED',
      'SHIPPED',
      'INVALID',
      'INVALID',
    ],
    ['같은 상태', 'PRINTING', 'PRINTING', 'DUPLICATE', 'DUPLICATE'],
    ['출고된 주문에 출고', 'SHIPPED', 'SHIPPED', 'DUPLICATE', 'DUPLICATE'],
    ['다음 상태 QUEUED → PRINTING', 'QUEUED', 'PRINTING', 'LATE', 'APPLY'],
    [
      '다음 상태 PRINTING → COMPLETED',
      'PRINTING',
      'COMPLETED',
      'LATE',
      'APPLY',
    ],
    ['다음 상태 COMPLETED → SHIPPED', 'COMPLETED', 'SHIPPED', 'LATE', 'APPLY'],
    ['건너뛰기 QUEUED → COMPLETED', 'QUEUED', 'COMPLETED', 'LATE', 'INVALID'],
    ['건너뛰기 PRINTING → SHIPPED', 'PRINTING', 'SHIPPED', 'LATE', 'INVALID'],
  ] as const)('%s', (_, current, toStatus, early, onTime) => {
    expect(mesDecision(current, toStatus, true)).toBe(early);
    expect(mesDecision(current, toStatus, false)).toBe(onTime);
  });
});
