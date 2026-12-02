import { orderShippingSchema } from '../orders/order-creation.schema';
import {
  ADDRESS_LABEL_MAX,
  createAddressSchema,
  updateAddressSchema,
} from './addresses.schema';

const home = {
  recipientName: ' 홍길동 ',
  phone: '010-1234-5678',
  postalCode: '06236',
  address1: '서울 강남구 테헤란로 212',
  address2: '12층',
};

describe('배송지 요청 검증', () => {
  it('추가: 앞뒤 공백을 빼고 연락처는 숫자만 남긴다. 빈 이름·배송 요청은 없음', () => {
    expect(
      createAddressSchema.parse({ ...home, label: ' ', note: '' }),
    ).toEqual({
      recipientName: '홍길동',
      phone: '01012345678',
      postalCode: '06236',
      address1: '서울 강남구 테헤란로 212',
      address2: '12층',
      label: undefined,
      note: undefined,
    });
    expect(
      createAddressSchema.parse({ ...home, label: ' 집 ', isDefault: true }),
    ).toMatchObject({ label: '집', isDefault: true });
  });

  it('추가: 저장한 배송지는 주문의 shipping 규칙을 그대로 통과한다', () => {
    const { label, isDefault, ...shipping } = createAddressSchema.parse({
      ...home,
      label: '집',
      isDefault: false,
      note: '문 앞',
    });
    expect([label, isDefault]).toEqual(['집', false]);
    expect(orderShippingSchema.safeParse(shipping).success).toBe(true);
  });

  it.each([
    ['받는 분 없음', { recipientName: ' ' }],
    ['연락처 형식', { phone: '1234' }],
    ['우편번호 4자리', { postalCode: '0623' }],
    ['상세 주소 없음', { address2: '' }],
    ['이름이 너무 김', { label: 'x'.repeat(ADDRESS_LABEL_MAX + 1) }],
    ['배송 요청이 너무 김', { note: 'x'.repeat(201) }],
    ['모르는 칸', { userId: 'usr_other' }],
  ])('추가: %s → 거절', (_name, patch) => {
    expect(createAddressSchema.safeParse({ ...home, ...patch }).success).toBe(
      false,
    );
  });

  it('수정: 보낸 항목만 남기고, 이름·배송 요청은 null·빈 칸이면 지운다', () => {
    expect(updateAddressSchema.parse({ phone: '02-123-4567' })).toEqual({
      phone: '021234567',
    });
    expect(updateAddressSchema.parse({ label: '', note: null })).toEqual({
      label: null,
      note: null,
    });
    expect(updateAddressSchema.parse({ isDefault: true })).toEqual({
      isDefault: true,
    });
  });

  it.each([
    ['빈 본문', {}],
    ['기본 해제', { isDefault: false }],
    ['받는 분을 비움', { recipientName: '' }],
    ['상세 주소를 null로', { address2: null }],
    ['모르는 칸', { addressId: 'adr_other' }],
  ])('수정: %s → 거절', (_name, body) => {
    expect(updateAddressSchema.safeParse(body).success).toBe(false);
  });
});
