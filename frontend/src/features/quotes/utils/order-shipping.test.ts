import { describe, expect, it } from 'vitest';
import {
  address1Input,
  initialShipping,
  ownerShipping,
  postalCodeInput,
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
  address2: '101동 1001호',
  note: '',
};

describe('initialShipping', () => {
  it('회원 이름 · 연락처를 채우고, 없으면 빈 칸', () => {
    expect(
      initialShipping({ name: ' 김오리 ', phone: '01012345678' }),
    ).toMatchObject({
      recipientName: '김오리',
      // 하이픈 없이 저장한 연락처도 칸에는 하이픈을 넣어 보인다 (5차 QA 1번)
      phone: '010-1234-5678',
      postalCode: '',
    });
    expect(initialShipping({ name: null, phone: null })).toMatchObject({
      recipientName: '',
      phone: '',
    });
    expect(initialShipping(null).recipientName).toBe('');
  });
});

describe('ownerShipping (5차 QA 2번 내 정보로 채우기)', () => {
  it('회원 이름 · 연락처를 받는 분 칸 모양으로, 둘 다 없으면 null', () => {
    expect(ownerShipping({ name: ' 김오리 ', phone: '01012345678' })).toEqual({
      recipientName: '김오리',
      phone: '010-1234-5678',
    });
    expect(ownerShipping({ name: '김오리', phone: null })).toEqual({
      recipientName: '김오리',
    });
    expect(ownerShipping({ name: null, phone: '01012345678' })).toEqual({
      phone: '010-1234-5678',
    });
    expect(ownerShipping({ name: ' ', phone: null })).toBeNull();
    expect(ownerShipping(null)).toBeNull();
  });
});

describe('validateShipping', () => {
  it('다 채우면 오류 없음 (배송 요청은 비워도 된다)', () => {
    expect(validateShipping(filled)).toEqual({});
  });

  it('상세 주소는 필수다 (2차 QA 16)', () => {
    expect(validateShipping({ ...filled, address2: '  ' })).toEqual({
      address2: '상세 주소를 입력해주세요.',
    });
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
      ok ? undefined : '연락처를 정확히 입력해주세요. 예: 010-1234-5678',
    );
  });

  it('우편번호가 숫자 5자리가 아니면 주소를 다시 찾게 한다', () => {
    expect(validateShipping({ ...filled, postalCode: '1234' }).postalCode).toBe(
      '주소를 다시 찾아주세요.',
    );
  });

  describe('직접 입력 (주소 찾기를 못 쓸 때)', () => {
    it('빈 우편번호 · 주소는 칸마다 입력을 안내한다', () => {
      expect(
        validateShipping({ ...filled, postalCode: ' ', address1: '' }, true),
      ).toEqual({
        postalCode: '우편번호를 입력해주세요.',
        address1: '주소를 입력해주세요.',
      });
    });

    it.each(['1234', '123456', '06-22', '０６２２０'])(
      '우편번호 %s는 숫자 5자리를 안내한다 (서버와 같은 규칙)',
      (postalCode) => {
        expect(validateShipping({ ...filled, postalCode }, true)).toEqual({
          postalCode: '우편번호 5자리를 입력해주세요.',
        });
      },
    );

    it('주소는 앞뒤 공백을 뺀 200자까지', () => {
      expect(
        validateShipping(
          { ...filled, address1: ` ${'가'.repeat(200)} ` },
          true,
        ),
      ).toEqual({});
      expect(
        validateShipping({ ...filled, address1: '가'.repeat(201) }, true),
      ).toEqual({ address1: '200자까지 입력할 수 있어요.' });
    });

    it('입력한 우편번호는 숫자만, 주소는 한 줄로 남긴다', () => {
      expect(postalCodeInput(' 06-220 ')).toBe('06220');
      expect(postalCodeInput('０６２２０')).toBe('06220');
      // 숫자만 남긴 뒤 5자리까지 (6자리째는 입력 중에 들어가지 않는다)
      expect(postalCodeInput('062201')).toBe('06220');
      expect(postalCodeInput('06-2201')).toBe('06220');
      expect(address1Input('서울 강남구\r\n  테헤란로 212')).toBe(
        '서울 강남구 테헤란로 212',
      );
    });

    it('보낼 때 우편번호 앞뒤 공백을 뺀다', () => {
      expect(
        shippingBody({ ...filled, postalCode: ' 06220 ' }).postalCode,
      ).toBe('06220');
    });
  });

  it('긴 상세 주소 · 배송 요청은 한도를 알린다', () => {
    expect(
      validateShipping({
        ...filled,
        note: 'a'.repeat(201),
        address2: 'b'.repeat(200),
      }),
    ).toEqual({ note: '200자까지 입력할 수 있어요.' });
    expect(
      validateShipping({ ...filled, address2: 'b'.repeat(201) }).address2,
    ).toBe('200자까지 입력할 수 있어요.');
  });
});

describe('shippingBody', () => {
  it('앞뒤 공백을 빼고 상세 주소는 늘 보내며, 빈 배송 요청은 보내지 않는다', () => {
    expect(
      shippingBody({
        ...filled,
        recipientName: ' 김오리 ',
        address2: ' 101동 1001호 ',
        note: ' 문 앞 ',
      }),
    ).toEqual({
      recipientName: '김오리',
      phone: '010-1234-5678',
      postalCode: '06220',
      address1: '서울 강남구 테헤란로 212 (역삼동)',
      address2: '101동 1001호',
      note: '문 앞',
    });
    expect(shippingBody({ ...filled, note: '  ' })).not.toHaveProperty('note');
  });
});

describe('shippingServerErrors', () => {
  it('서버 경로를 칸 오류로 바꾸고, 주소는 주소 칸에 붙인다', () => {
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
      phone: '연락처를 정확히 입력해주세요. 예: 010-1234-5678',
      address1: '주소를 다시 찾아주세요.',
      note: '200자까지 입력할 수 있어요.',
      shippingPrivacy: '배송 정보 수집 · 이용에 동의해주세요.',
    });
  });

  it('직접 입력한 우편번호 · 주소가 거절되면 다시 확인하게 한다', () => {
    expect(
      shippingServerErrors(['shipping.postalCode', 'shipping.address1'], true),
    ).toEqual({
      postalCode: '우편번호를 다시 확인해주세요.',
      address1: '주소를 다시 확인해주세요.',
    });
  });

  it('칸에 붙일 수 없는 경로는 빼기', () => {
    expect(
      shippingServerErrors(['revisionNo', 'shipping', 'consents']),
    ).toEqual({});
  });
});
