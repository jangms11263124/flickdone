import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api/api-error';
import { PHONE_FORMAT_MESSAGE } from '@/shared/utils/phone';
import type { SavedAddress } from '../api/addresses-api';
import {
  ADDRESS_LABEL_MAX,
  ADDRESS_MESSAGES,
  addressName,
  addressSaveFailure,
  addressShipping,
  addressValues,
  createAddressBody,
  matchingAddress,
  updateAddressBody,
  validateAddress,
  type AddressValues,
} from './address-form';

const home: SavedAddress = {
  addressId: 'adr_home',
  label: '집',
  recipientName: '김오리',
  phone: '01012345678',
  postalCode: '06220',
  address1: '서울 강남구 테헤란로 212',
  address2: '10층',
  note: null,
  isDefault: true,
};
const values: AddressValues = {
  label: ' 회사 ',
  recipientName: ' 김오리 ',
  phone: '010-1234-5678',
  postalCode: '06220',
  address1: '서울 강남구 테헤란로 212',
  address2: ' 10층 ',
  note: '',
};

describe('저장한 배송지 → 칸 값', () => {
  it('연락처에 하이픈을 넣고 없는 배송 요청 · 이름은 빈 칸으로 둔다', () => {
    expect(addressShipping(home)).toEqual({
      recipientName: '김오리',
      phone: '010-1234-5678',
      postalCode: '06220',
      address1: '서울 강남구 테헤란로 212',
      address2: '10층',
      note: '',
    });
    expect(addressValues({ ...home, label: null }).label).toBe('');
  });

  it('부르는 이름은 배송지 이름, 없으면 받는 분', () => {
    expect(addressName(home)).toBe('집');
    expect(addressName({ ...home, label: null })).toBe('김오리');
  });
});

describe('배송지 폼 검증 · 본문', () => {
  it('받는 분 · 주소 규칙은 주문과 같고, 배송지 이름은 30자까지', () => {
    expect(validateAddress(values)).toEqual({});
    expect(
      validateAddress({
        ...values,
        label: 'x'.repeat(ADDRESS_LABEL_MAX + 1),
        recipientName: '',
        address2: '',
      }),
    ).toEqual({
      label: '30자까지 입력할 수 있어요.',
      recipientName: '받는 분 이름을 입력해주세요.',
      address2: '상세 주소를 입력해주세요.',
    });
  });

  it('추가: 앞뒤 공백을 빼고 빈 이름 · 배송 요청 · 꺼진 기본 지정은 보내지 않는다', () => {
    expect(createAddressBody(values, false)).toEqual({
      label: '회사',
      recipientName: '김오리',
      phone: '010-1234-5678',
      postalCode: '06220',
      address1: '서울 강남구 테헤란로 212',
      address2: '10층',
    });
    expect(
      createAddressBody({ ...values, label: '', note: '문 앞' }, true),
    ).toMatchObject({ note: '문 앞', isDefault: true });
    expect(
      createAddressBody({ ...values, label: ' ' }, true),
    ).not.toHaveProperty('label');
  });

  it('수정: 비운 이름 · 배송 요청은 null로 지우고, 기본 지정은 켰을 때만 보낸다', () => {
    expect(updateAddressBody({ ...values, label: '' }, false)).toEqual({
      label: null,
      recipientName: '김오리',
      phone: '010-1234-5678',
      postalCode: '06220',
      address1: '서울 강남구 테헤란로 212',
      address2: '10층',
      note: null,
    });
    expect(updateAddressBody(values, true)).toMatchObject({
      label: '회사',
      isDefault: true,
    });
  });
});

describe('matchingAddress', () => {
  it('받는 분 · 연락처(숫자만 비교) · 주소가 같은 배송지를 찾는다. 이름 · 배송 요청은 보지 않는다', () => {
    const typed = { ...addressShipping(home), note: '경비실' };
    expect(matchingAddress(typed, [home])?.addressId).toBe('adr_home');
    expect(
      matchingAddress({ ...typed, phone: '01012345678' }, [home]),
    ).toBeTruthy();
    expect(
      matchingAddress({ ...typed, address2: '11층' }, [home]),
    ).toBeUndefined();
    expect(matchingAddress(typed, [])).toBeUndefined();
  });
});

describe('addressSaveFailure', () => {
  const invalid = (...paths: string[]) =>
    new ApiError(400, 'VALIDATION_FAILED', 'invalid', {
      fields: paths.map((path) => ({ path, reason: 'x' })),
    });

  it('서버가 거절한 칸은 칸 오류로 바꾼다', () => {
    expect(
      addressSaveFailure(invalid('phone', 'label', 'postalCode'), false, 10),
    ).toEqual({
      fields: {
        phone: PHONE_FORMAT_MESSAGE,
        label: '30자까지 입력할 수 있어요.',
        postalCode: '주소를 다시 찾아주세요.',
      },
    });
  });

  it('가득 참 · 없어진 배송지 · 그 밖의 실패는 창 안 안내로', () => {
    expect(
      addressSaveFailure(
        new ApiError(409, 'ADDRESS_LIMIT_REACHED', 'x', { limit: 10 }),
        false,
        10,
      ),
    ).toEqual({ message: ADDRESS_MESSAGES.limit(10) });
    expect(
      addressSaveFailure(new ApiError(404, 'NOT_FOUND', 'x'), false, 10),
    ).toEqual({ message: ADDRESS_MESSAGES.gone, gone: true });
    expect(addressSaveFailure(new Error('network'), false, 10)).toEqual({
      message: ADDRESS_MESSAGES.saveFailed,
    });
    // 칸에 붙일 수 없는 형식 오류는 일반 안내
    expect(addressSaveFailure(invalid('unknown'), false, 10)).toEqual({
      message: ADDRESS_MESSAGES.saveFailed,
    });
  });
});
