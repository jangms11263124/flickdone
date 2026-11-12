import {
  hasTemplate,
  MissingFactError,
  notificationMail,
  type MailFacts,
} from './notification-mail';

const ORIGIN = 'https://flickdone.co.kr';
const mail = (template: string, facts: MailFacts) =>
  hasTemplate(template)
    ? notificationMail(template, 'c@example.com', facts, ORIGIN)
    : undefined;
const order: MailFacts = { orderNo: 'ORD-261023-0001', amountKrw: 1_234_500 };
const quote: MailFacts = { quoteNo: 'Q-261023-0001', amountKrw: 29_700 };

describe('알림 메일 문구', () => {
  it.each([
    ['ORDER_RECEIVED', '주문이 접수되었습니다', ['1,234,500원 (부가세 포함)']],
    ['PAYMENT_CONFIRMED', '결제가 확인되었습니다', ['결제 금액: 1,234,500원']],
    [
      'REMAKE_PAYMENT_CONFIRMED',
      '추가 청구 입금이 확인되었습니다',
      ['입금 금액: 1,234,500원'],
    ],
    ['ORDER_PRINTING', '제작을 시작했습니다', []],
    ['ORDER_COMPLETED', '제작이 끝났습니다', ['곧 출고합니다.']],
    ['ORDER_SHIPPED', '주문이 출고되었습니다', []],
  ])('%s: 제목·주문번호·주문 화면 링크', (template, title, lines) => {
    const m = mail(template, order);
    expect(m?.to).toBe('c@example.com');
    expect(m?.subject).toBe(`[flickdone] ${title} (ORD-261023-0001)`);
    expect(m?.text).toContain('주문번호: ORD-261023-0001');
    for (const line of lines) expect(m?.text).toContain(line);
    expect(m?.text.split('\n').at(-1)).toBe(`${ORIGIN}/orders/ORD-261023-0001`);
  });

  it('반려는 사유를 넣고, 취소는 사유를 넣지 않으며, 결제한 주문이면 환불 안내', () => {
    const rejected = mail('ORDER_REJECTED', {
      ...order,
      reason: '형상 오류',
      refund: true,
    });
    expect(rejected?.text).toContain('사유: 형상 오류');
    expect(rejected?.text).toContain('환불');
    const cancelled = mail('ORDER_CANCELLED', {
      ...order,
      reason: '고객 요청',
      refund: false,
    });
    expect(cancelled?.subject).toContain('주문이 취소되었습니다');
    expect(cancelled?.text).not.toContain('환불');
    expect(cancelled?.text).not.toContain('사유'); // 취소 메일에는 사유를 넣지 않음
    const paidCancel = mail('ORDER_CANCELLED', { ...order, refund: true });
    expect(paidCancel?.text).toContain('결제하신 금액은 환불해드립니다.');
  });

  it('추가 청구 안내: 청구액·부가세·합계·새 예상 납기', () => {
    const m = mail('ORDER_REMAKE_CHARGE', {
      ...order,
      remake: { chargeKrw: 30_000, vatKrw: 3_000, dueDate: '2026-11-02' },
    });
    expect(m?.text).toContain('30,000원 + 부가세 3,000원 = 33,000원');
    expect(m?.text).toContain('새 예상 납기: 2026-11-02');
  });

  it('견적 승인: 청구 금액·주문 기한(KST)·견적 화면 링크', () => {
    const m = mail('QUOTE_APPROVED', {
      ...quote,
      expiresAt: new Date('2026-11-06T03:00:00Z'),
    });
    expect(m?.subject).toBe(
      '[flickdone] 견적 검토가 끝났습니다 (Q-261023-0001)',
    );
    expect(m?.text).toContain('29,700원 (부가세 포함)');
    expect(m?.text).toContain('주문 기한: 2026년 11월 6일');
    expect(m?.text).toContain('오후 12:00');
    expect(m?.text.split('\n').at(-1)).toBe(`${ORIGIN}/quotes/Q-261023-0001`);
  });

  it('견적 조정: 조정 사유·조정된 청구 금액·주문 기한', () => {
    const m = mail('QUOTE_ADJUSTED', {
      ...quote,
      reason: '수리 실패 품목 수동 단가',
      expiresAt: new Date('2026-11-06T03:00:00Z'),
    });
    expect(m?.subject).toBe(
      '[flickdone] 운영자가 견적을 조정했습니다 (Q-261023-0001)',
    );
    expect(m?.text).toContain('사유: 수리 실패 품목 수동 단가');
    expect(m?.text).toContain('29,700원 (부가세 포함)');
    expect(m?.text).toContain('2026년 11월 6일');
    expect(() => mail('QUOTE_ADJUSTED', { quoteNo: 'Q-1' })).toThrow(
      MissingFactError,
    ); // 금액
  });

  it('견적 반려: 반려 사유', () => {
    const m = mail('QUOTE_REJECTED', { ...quote, reason: '출력 불가 형상' });
    expect(m?.subject).toBe(
      '[flickdone] 견적이 반려되었습니다 (Q-261023-0001)',
    );
    expect(m?.text).toContain('사유: 출력 불가 형상');
  });

  it('환불 완료: 환불 금액 (ERD 6.9)', () => {
    const m = mail('REFUND_COMPLETED', { ...order, amountKrw: 29_700 });
    expect(m?.subject).toBe(
      '[flickdone] 환불이 완료되었습니다 (ORD-261023-0001)',
    );
    expect(m?.text).toContain('환불 금액: 29,700원');
  });

  it('꼭 필요한 값(추가 청구 정보·금액·번호)이 없으면 빈 값으로 만들지 않고 MissingFactError', () => {
    expect(() => mail('ORDER_REMAKE_CHARGE', order)).toThrow(MissingFactError); // 추가 청구 정보
    expect(() => mail('QUOTE_APPROVED', { quoteNo: 'Q-1' })).toThrow(
      MissingFactError,
    ); // 금액
    expect(() => mail('QUOTE_APPROVED', order)).toThrow(MissingFactError); // 주문 행에 견적 종류
    expect(() => mail('ORDER_SHIPPED', quote)).toThrow(MissingFactError); // 견적 행에 주문 종류
  });

  it('재제작 추가 청구가 0원이면 입금 안내 없이 새 납기만', () => {
    const m = mail('ORDER_REMAKE_CHARGE', {
      ...order,
      remake: { chargeKrw: 0, vatKrw: 0, dueDate: '2026-11-02' },
    });
    expect(m?.subject).toBe('[flickdone] 재제작 안내 (ORD-261023-0001)');
    expect(m?.text).toContain('추가 청구는 없습니다');
    expect(m?.text).toContain('새 예상 납기: 2026-11-02');
    expect(m?.text).not.toContain('원 +');
    expect(m?.text).not.toContain('입금');
  });

  it('견적 반려는 가격이 없는 견적에도 나간다 (금액을 넣지 않음)', () => {
    const m = mail('QUOTE_REJECTED', {
      quoteNo: 'Q-1',
      reason: '가격 산정 불가',
    });
    expect(m?.text).toContain('사유: 가격 산정 불가');
    expect(m?.text).not.toContain('원');
  });

  it('모르는 종류면 메일을 만들지 않는다', () => {
    expect(mail('SOMETHING_NEW', order)).toBeUndefined();
    expect(mail('toString', order)).toBeUndefined();
  });
});
