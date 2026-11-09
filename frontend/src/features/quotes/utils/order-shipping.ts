import type { SessionUser } from '@/features/auth/types/session';
import type { PrivacyItem } from '@/features/auth/components/privacy-consent';
import type { FieldErrors } from '@/features/auth/utils/auth-validation';
import type { CreateOrderRequest } from '../api/order-api';

/** 05-3 받는 분 · 배송지 칸 (POST /orders `shipping`, S15P31D110-287 · -290) */
export type ShippingValues = {
  recipientName: string;
  phone: string;
  postalCode: string;
  address1: string;
  address2: string;
  note: string;
};

export type ShippingField = keyof ShippingValues;

/** 화면 위에서 아래 순서. 제출할 때 이 순서로 첫 오류 칸에 포커스한다 */
export const SHIPPING_FIELDS: readonly ShippingField[] = [
  'recipientName',
  'phone',
  'postalCode',
  'address1',
  'address2',
  'note',
];

/** 서버 검증과 같은 한도 (docs/api.md 7장 POST /orders 받는 분 · 배송지. 앞뒤 공백을 뺀 길이) */
export const SHIPPING_MAX = {
  recipientName: 50,
  phone: 13,
  address1: 200,
  address2: 200,
  note: 200,
} as const;

export type OrderShipping = NonNullable<CreateOrderRequest['shipping']>;
export type OrderConsents = NonNullable<CreateOrderRequest['consents']>;

// 서버와 같은 규칙: 휴대폰(010 · 011 · 016 ~ 019) · 서울 02 · 지역 0[3-6][1-5] · 인터넷 전화 070, 하이픈 허용
const PHONE_PATTERN = /^(01[016789]|02|0[3-6][1-5]|070)-?\d{3,4}-?\d{4}$/;
const POSTAL_CODE_PATTERN = /^\d{5}$/;

/** 문구는 토스 UX 라이팅을 따른다: 할 일만 짧게 */
export const SHIPPING_MESSAGES = {
  recipientName: '받는 분 이름을 입력해주세요.',
  recipientNameAgain: '받는 분 이름을 다시 확인해주세요.',
  phoneEmpty: '연락처를 입력해주세요.',
  phoneFormat: '연락처를 정확히 입력해주세요.',
  address: '주소 찾기로 주소를 골라주세요.',
  addressAgain: '주소를 다시 찾아주세요.',
  tooLong: (max: number) => `${max}자까지 입력할 수 있어요.`,
} as const;

/** 처음 값. 회원 정보의 이름 · 연락처가 있으면 채워 둔다 */
export function initialShipping(
  user: Pick<SessionUser, 'name' | 'phone'> | null,
): ShippingValues {
  return {
    recipientName: user?.name?.trim() ?? '',
    phone: user?.phone?.trim() ?? '',
    postalCode: '',
    address1: '',
    address2: '',
    note: '',
  };
}

/**
 * 받는 분 · 배송지 검증. 상세 주소 · 배송 요청은 비워도 된다.
 * 우편번호 · 주소는 주소 찾기로만 채우므로 빠지면 주소 찾기를 안내한다
 */
export function validateShipping(
  values: ShippingValues,
): FieldErrors<ShippingField> {
  const errors: FieldErrors<ShippingField> = {};
  const name = values.recipientName.trim();
  if (!name) errors.recipientName = SHIPPING_MESSAGES.recipientName;
  else if (name.length > SHIPPING_MAX.recipientName)
    errors.recipientName = SHIPPING_MESSAGES.tooLong(
      SHIPPING_MAX.recipientName,
    );

  const phone = values.phone.trim();
  if (!phone) errors.phone = SHIPPING_MESSAGES.phoneEmpty;
  else if (!PHONE_PATTERN.test(phone))
    errors.phone = SHIPPING_MESSAGES.phoneFormat;

  if (!values.postalCode || !values.address1.trim()) {
    errors.postalCode = SHIPPING_MESSAGES.address;
  } else if (!POSTAL_CODE_PATTERN.test(values.postalCode)) {
    errors.postalCode = SHIPPING_MESSAGES.addressAgain;
  }

  for (const field of ['address2', 'note'] as const) {
    if (values[field].trim().length > SHIPPING_MAX[field])
      errors[field] = SHIPPING_MESSAGES.tooLong(SHIPPING_MAX[field]);
  }
  return errors;
}

/** POST /orders `shipping`. 앞뒤 공백을 빼고, 비운 상세 주소 · 배송 요청은 보내지 않는다 */
export function shippingBody(values: ShippingValues): OrderShipping {
  const address2 = values.address2.trim();
  const note = values.note.trim();
  return {
    recipientName: values.recipientName.trim(),
    phone: values.phone.trim(),
    postalCode: values.postalCode,
    address1: values.address1.trim(),
    ...(address2 && { address2 }),
    ...(note && { note }),
  };
}

/** 서버가 형식 오류로 돌려준 칸(`details.fields[].path`)을 화면 칸 오류로 */
export type ServerFieldErrors = FieldErrors<ShippingField | 'shippingPrivacy'>;

/**
 * 400 VALIDATION_FAILED의 `fields[].path`('shipping.phone' · 'consents.shippingPrivacy')를 칸 오류로 바꾼다.
 * 우편번호 · 주소는 주소 찾기 칸 하나에 보인다. 칸에 붙일 수 없는 경로만 있으면 빈 객체
 */
export function shippingServerErrors(
  paths: readonly string[],
): ServerFieldErrors {
  const errors: ServerFieldErrors = {};
  for (const path of paths) {
    const [group, field] = path.split('.');
    if (group === 'consents' && field === 'shippingPrivacy') {
      errors.shippingPrivacy = SHIPPING_CONSENT_MESSAGE;
      continue;
    }
    if (group !== 'shipping') continue;
    switch (field) {
      // 빈 칸은 화면이 먼저 막으므로 서버 거절은 길이 · 공백 같은 다른 이유다
      case 'recipientName':
        errors.recipientName = SHIPPING_MESSAGES.recipientNameAgain;
        break;
      case 'phone':
        errors.phone = SHIPPING_MESSAGES.phoneFormat;
        break;
      case 'postalCode':
      case 'address1':
        errors.postalCode = SHIPPING_MESSAGES.addressAgain;
        break;
      case 'address2':
      case 'note':
        errors[field] = SHIPPING_MESSAGES.tooLong(SHIPPING_MAX[field]);
        break;
    }
  }
  return errors;
}

export const SHIPPING_CONSENT_MESSAGE = '배송 정보 수집 · 이용에 동의해주세요.';

/**
 * 배송 정보 수집 · 이용 고지 (05-3 '보기'). 법에서 정한 고지라 해요체가 아닌 문어체로 쓴다.
 * 탈퇴하면 서버가 주문의 받는 분 · 배송지를 지운다(docs/api.md 7장, ERD 5.11). 보유 기간 · 택배사 위탁 고지는 기업 확인 대상이다
 */
export const SHIPPING_PRIVACY_ITEMS: readonly PrivacyItem[] = [
  {
    term: '수집 항목',
    detail:
      '필수: 받는 분 이름, 연락처, 우편번호, 주소. 선택: 상세 주소, 배송 요청 사항',
  },
  { term: '이용 목적', detail: '주문 상품 배송 및 배송 관련 연락' },
  { term: '보유 기간', detail: '회원 탈퇴 시까지 보관합니다.' },
  {
    term: '동의를 거부할 권리',
    detail:
      '동의를 거부할 수 있습니다. 단, 동의하지 않으면 주문할 수 없습니다.',
  },
];
