import { describe, expect, it } from 'vitest';
import {
  initialShipping,
  shippingBody,
  shippingServerErrors,
  validateShipping,
  type ShippingValues,
} from './order-shipping';

const filled: ShippingValues = {
  recipientName: '김오리',
  phone: '010-1234-5678',
  postalCode: '06220',
  address1: '서울 강남구 테헤란로 212 (역삼동)',
  address2: '',
  note: '',
};

describe('initialShipping', () => {
  it('회원 이름 · 연락처를 채우고, 없으면 빈 칸', () => {
    expect(
      initialShipping({ name: ' 김오리 ', phone: '01012345678' }),
    ).toMatchObject({
      recipientName: '김오리',
      phone: '01012345678',
      postalCode: '',
    });
    expect(initialShipping({ name: null, phone: null })).toMatchObject({
      recipientName: '',
      phone: '',
    });
    expect(initialShipping(null).recipientName).toBe('');
  });
});

describe('validateShipping', () => {
  it('다 채우면 오류 없음 (상세 주소 · 배송 요청은 비워도 된다)', () => {
    expect(validateShipping(filled)).toEqual({});
  });

  it('빈 칸은 칸마다, 우편번호 · 주소는 주소 찾기를 안내한다', () => {
    expect(
      validateShipping({
        ...filled,
        recipientName: '  ',
        phone: '',
        postalCode: '',
        address1: '',
      }),
    ).toEqual({
      recipientName: '받는 분 이름을 입력해주세요.',
      phone: '연락처를 입력해주세요.',
      postalCode: '주소 찾기로 주소를 골라주세요.',
    });
  });

  it.each([
    ['010-1234-5678', true],
    ['01012345678', true],
    ['02-123-4567', true],
    ['031-123-4567', true],
    ['070-1234-5678', true],
    ['0101234567', true],
    ['1012345678', false],
    ['010-12-5678', false],
    ['+82 10-1234-5678', false],
    ['010 1234 5678', false],
    ['050-1234-5678', false],
  ])('연락처 %s → 통과 %s (서버와 같은 규칙)', (phone, ok) => {
    expect(validateShipping({ ...filled, phone }).phone).toBe(
      ok ? undefined : '연락처를 정확히 입력해주세요.',
    );
  });

  it('우편번호가 숫자 5자리가 아니면 주소를 다시 찾게 한다', () => {
    expect(validateShipping({ ...filled, postalCode: '1234' }).postalCode).toBe(
      '주소를 다시 찾아주세요.',
    );
  });

  it('긴 상세 주소 · 배송 요청은 한도를 알린다', () => {
    expect(
      validateShipping({
        ...filled,
        note: 'a'.repeat(201),
        address2: 'b'.repeat(200),
      }),
    ).toEqual({ note: '200자까지 입력할 수 있어요.' });
  });
});

describe('shippingBody', () => {
  it('앞뒤 공백을 빼고 빈 상세 주소 · 배송 요청은 보내지 않는다', () => {
    expect(
      shippingBody({
        ...filled,
        recipientName: ' 김오리 ',
        address2: '  ',
        note: ' 문 앞 ',
      }),
    ).toEqual({
      recipientName: '김오리',
      phone: '010-1234-5678',
      postalCode: '06220',
      address1: '서울 강남구 테헤란로 212 (역삼동)',
      note: '문 앞',
    });
  });
});

describe('shippingServerErrors', () => {
  it('서버 경로를 칸 오류로 바꾸고, 우편번호 · 주소는 주소 칸 하나로 모은다', () => {
    expect(
      shippingServerErrors([
        'shipping.recipientName',
        'shipping.phone',
        'shipping.address1',
        'shipping.note',
        'consents.shippingPrivacy',
      ]),
    ).toEqual({
      recipientName: '받는 분 이름을 다시 확인해주세요.',
      phone: '연락처를 정확히 입력해주세요.',
      postalCode: '주소를 다시 찾아주세요.',
      note: '200자까지 입력할 수 있어요.',
      shippingPrivacy: '배송 정보 수집 · 이용에 동의해주세요.',
    });
  });

  it('칸에 붙일 수 없는 경로는 빼기', () => {
    expect(
      shippingServerErrors(['revisionNo', 'shipping', 'consents']),
    ).toEqual({});
  });
});
