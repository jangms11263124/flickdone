import {
  orderEventQuerySchema,
  orderListQuerySchema,
} from './order-query.schema';

describe('주문 조회 계약 경계', () => {
  it('기본 페이징과 편집 가능한 필터를 구분한다', () => {
    expect(orderListQuerySchema.parse({})).toEqual({ page: 1, size: 20 });
    expect(
      orderListQuerySchema.parse({
        q: '  0003  ',
        status: 'ALL',
        due: 'OVERDUE',
      }),
    ).toMatchObject({ q: '0003', status: 'ALL', due: 'OVERDUE' });
  });
  it.each([
    { page: '0' },
    { page: '1.5' },
    { page: '1e2' },
    { page: '-1' },
    { page: ['1', '2'] },
    { size: '101' },
    { page: '9007199254740991', size: '100' },
    { from: '2026-02-29' },
    { from: '0000-01-01' },
    { from: '2026-10-23', to: '2026-10-22' },
    { status: 'CLOSED' },
    { paymentStatus: 'UNKNOWN' },
    { due: 'PAST' },
    { q: 'a'.repeat(129) },
    { email: '' },
    { email: '   ' },
    { email: 'buy er' },
    { email: 'buy\ner' },
    { email: 'a'.repeat(240) + '@example.invalid' },
    { email: ['first@example.invalid', 'second@example.invalid'] },
  ])('잘못된 조회 조건을 거절한다: %j', (input) => {
    expect(orderListQuerySchema.safeParse(input).success).toBe(false);
  });
  it('같은 시작·종료일과 단독 날짜 필터를 허용한다', () => {
    expect(
      orderListQuerySchema.parse({ from: '2026-10-22', to: '2026-10-22' }),
    ).toMatchObject({ from: '2026-10-22', to: '2026-10-22' });
    expect(orderListQuerySchema.safeParse({ from: '2026-10-22' }).success).toBe(
      true,
    );
    expect(orderListQuerySchema.safeParse({ to: '2026-10-22' }).success).toBe(
      true,
    );
  });
  it('이메일은 가입과 같은 공백 제거·소문자 정규화를 하고 +와 _는 보존한다', () => {
    expect(
      orderListQuerySchema.parse({
        email: '  Buyer+First_01@Example.INVALID  ',
      }),
    ).toMatchObject({ email: 'buyer+first_01@example.invalid' });
  });
  it.each(['a', 'ap', 'appr', 'buyer@', 'buyer@example.', '%', '_', '!'])(
    '입력 중인 이메일 접두어 %s는 완성된 주소가 아니어도 허용한다',
    (email) => {
      expect(orderListQuerySchema.parse({ email })).toMatchObject({ email });
    },
  );
  it('이력 페이지 한도도 동일하게 적용한다', () => {
    expect(orderEventQuerySchema.parse({ size: '100' })).toEqual({
      page: 1,
      size: 100,
    });
    expect(orderEventQuerySchema.safeParse({ size: '101' }).success).toBe(
      false,
    );
  });
});
