import type { SessionUser } from '@/features/auth/types/session';
import type { PrivacyItem } from '@/features/auth/components/privacy-consent';
import type { FieldErrors } from '@/features/auth/utils/auth-validation';
import {
  PHONE_FORMAT_MESSAGE,
  PHONE_MAX,
  isPhoneFormat,
  phoneDisplay,
} from '@/shared/utils/phone';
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
  phone: PHONE_MAX,
  address1: 200,
  address2: 200,
  note: 200,
} as const;

export type OrderShipping = NonNullable<CreateOrderRequest['shipping']>;
export type OrderConsents = NonNullable<CreateOrderRequest['consents']>;

const POSTAL_CODE_PATTERN = /^\d{5}$/;

/** 문구는 토스 UX 라이팅을 따른다: 할 일만 짧게 */
export const SHIPPING_MESSAGES = {
  recipientName: '받는 분 이름을 입력해주세요.',
  recipientNameAgain: '받는 분 이름을 다시 확인해주세요.',
  phoneEmpty: '연락처를 입력해주세요.',
  phoneFormat: PHONE_FORMAT_MESSAGE,
  address: '주소 찾기로 주소를 골라주세요.',
  addressAgain: '주소를 다시 찾아주세요.',
  // 직접 입력할 때 (주소 찾기를 불러오지 못하거나 찾는 주소가 없을 때)
  postalCodeEmpty: '우편번호를 입력해주세요.',
  postalCodeFormat: '우편번호 5자리를 입력해주세요.',
  address1Empty: '주소를 입력해주세요.',
  address2Empty: '상세 주소를 입력해주세요.',
  address2Again: '상세 주소를 다시 확인해주세요.',
  postalCodeAgain: '우편번호를 다시 확인해주세요.',
  address1Again: '주소를 다시 확인해주세요.',
  tooLong: (max: number) => `${max}자까지 입력할 수 있어요.`,
} as const;

/** 로그인한 회원의 이름 · 연락처 중 값이 있는 칸만. 둘 다 없으면 null */
export function ownerShipping(
  user: Pick<SessionUser, 'name' | 'phone'> | null,
): Partial<Pick<ShippingValues, 'recipientName' | 'phone'>> | null {
  const recipientName = user?.name?.trim() ?? '';
  const phone = phoneDisplay(user?.phone ?? '');
  return recipientName || phone
    ? { ...(recipientName && { recipientName }), ...(phone && { phone }) }
    : null;
}

/** 처음 값. 회원 정보의 이름 · 연락처가 있으면 채워 둔다 */
export function initialShipping(
  user: Pick<SessionUser, 'name' | 'phone'> | null,
): ShippingValues {
  const owner = ownerShipping(user);
  return {
    recipientName: owner?.recipientName ?? '',
    phone: owner?.phone ?? '',
    postalCode: '',
    address1: '',
    address2: '',
    note: '',
  };
}

/**
 * 직접 입력한 우편번호에서 숫자만 남기고(전각 숫자는 반각으로, 공백 · 하이픈은 지운다) 5자리까지 둔다.
 * 6자리를 넘게 쳐도 입력 중에 바로 멈춘다. 모자란 자릿수는 검증이 알린다
 */
export function postalCodeInput(value: string): string {
  return value
    .replace(/[０-９]/g, (digit) =>
      String.fromCodePoint((digit.codePointAt(0) ?? 0) - 0xfee0),
    )
    .replace(/\D/g, '')
    .slice(0, 5);
}

/** 직접 입력한 기본 주소는 한 줄이다. 붙여 넣은 줄바꿈은 띄어쓰기 하나로 바꾼다 */
export function address1Input(value: string): string {
  // 줄바꿈이 든 공백 묶음만 띄어쓰기 하나로 바꾼다. 공백 묶음을 한 번만 훑어 긴 입력에서도 선형 시간이다
  return value.replace(/\s+/g, (run) => (/[\r\n]/.test(run) ? ' ' : run));
}

/**
 * 받는 분 · 배송지 검증. 배송 요청만 비워도 된다(상세 주소는 2차 QA 16으로 필수).
 * 주소 찾기로 채울 때는 우편번호 · 주소가 빠지면 우편번호 칸 하나에 주소 찾기를 안내한다.
 * 직접 입력(manualAddress)이면 서버 규칙(우편번호 숫자 5자리, 주소 1~200자)대로 칸마다 알린다
 */
export function validateShipping(
  values: ShippingValues,
  manualAddress = false,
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
  else if (!isPhoneFormat(phone)) errors.phone = SHIPPING_MESSAGES.phoneFormat;

  const postalCode = values.postalCode.trim();
  const address1 = values.address1.trim();
  if (manualAddress) validateManualAddress(errors, postalCode, address1);
  else validateSearchedAddress(errors, postalCode, address1);

  const address2 = values.address2.trim();
  if (!address2) errors.address2 = SHIPPING_MESSAGES.address2Empty;
  else if (address2.length > SHIPPING_MAX.address2)
    errors.address2 = SHIPPING_MESSAGES.tooLong(SHIPPING_MAX.address2);
  if (values.note.trim().length > SHIPPING_MAX.note)
    errors.note = SHIPPING_MESSAGES.tooLong(SHIPPING_MAX.note);
  return errors;
}

/** 직접 입력한 우편번호 · 기본 주소: 서버 규칙대로 칸마다 알린다 (validateShipping. 받은 errors에 같은 순서로 더한다) */
function validateManualAddress(
  errors: FieldErrors<ShippingField>,
  postalCode: string,
  address1: string,
) {
  if (!postalCode) errors.postalCode = SHIPPING_MESSAGES.postalCodeEmpty;
  else if (!POSTAL_CODE_PATTERN.test(postalCode))
    errors.postalCode = SHIPPING_MESSAGES.postalCodeFormat;
  if (!address1) errors.address1 = SHIPPING_MESSAGES.address1Empty;
  else if (address1.length > SHIPPING_MAX.address1)
    errors.address1 = SHIPPING_MESSAGES.tooLong(SHIPPING_MAX.address1);
}

/** 주소 찾기로 채운 우편번호 · 기본 주소: 빠지면 우편번호 칸 하나에 주소 찾기를 안내한다 (validateShipping) */
function validateSearchedAddress(
  errors: FieldErrors<ShippingField>,
  postalCode: string,
  address1: string,
) {
  if (!postalCode || !address1) {
    errors.postalCode = SHIPPING_MESSAGES.address;
  } else if (!POSTAL_CODE_PATTERN.test(postalCode)) {
    errors.postalCode = SHIPPING_MESSAGES.addressAgain;
  }
}

/** POST /orders `shipping`. 앞뒤 공백을 빼고, 비운 배송 요청은 보내지 않는다 */
export function shippingBody(values: ShippingValues): OrderShipping {
  const note = values.note.trim();
  return {
    recipientName: values.recipientName.trim(),
    phone: values.phone.trim(),
    postalCode: values.postalCode.trim(),
    address1: values.address1.trim(),
    address2: values.address2.trim(),
    ...(note && { note }),
  };
}

/** 서버가 형식 오류로 돌려준 칸(`details.fields[].path`)을 화면 칸 오류로 */
export type ServerFieldErrors = FieldErrors<ShippingField | 'shippingPrivacy'>;

/**
 * 400 VALIDATION_FAILED의 `fields[].path`('shipping.phone' · 'consents.shippingPrivacy')를 칸 오류로 바꾼다.
 * 주소는 주소 칸에 붙인다(직접 입력이면 고칠 칸, 주소 찾기면 다시 찾을 값). 칸에 붙일 수 없는 경로만 있으면 빈 객체
 */
export function shippingServerErrors(
  paths: readonly string[],
  manualAddress = false,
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
      // 주소 찾기로 고른 값은 다시 찾게, 직접 입력한 값은 고치게 한다
      case 'postalCode':
        errors.postalCode = manualAddress
          ? SHIPPING_MESSAGES.postalCodeAgain
          : SHIPPING_MESSAGES.addressAgain;
        break;
      case 'address1':
        errors.address1 = manualAddress
          ? SHIPPING_MESSAGES.address1Again
          : SHIPPING_MESSAGES.addressAgain;
        break;
      case 'address2':
        errors.address2 = SHIPPING_MESSAGES.address2Again;
        break;
      case 'note':
        errors.note = SHIPPING_MESSAGES.tooLong(SHIPPING_MAX.note);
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
      '필수: 받는 분 이름, 연락처, 우편번호, 주소, 상세 주소. 선택: 배송 요청 사항',
  },
  {
    term: '이용 목적',
    detail:
      '주문 상품 배송 및 배송 관련 연락. 배송지 목록에 저장을 선택한 경우 다음 주문의 배송지 입력',
  },
  { term: '보유 기간', detail: '회원 탈퇴 시까지 보관합니다.' },
  {
    term: '동의를 거부할 권리',
    detail:
      '동의를 거부할 수 있습니다. 단, 동의하지 않으면 주문할 수 없습니다.',
  },
];
