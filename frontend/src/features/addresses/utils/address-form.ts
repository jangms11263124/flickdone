import type { PrivacyItem } from '@/features/auth/components/privacy-consent';
import type { FieldErrors } from '@/features/auth/utils/auth-validation';
import {
  SHIPPING_FIELDS,
  SHIPPING_MESSAGES,
  shippingBody,
  shippingServerErrors,
  validateShipping,
  type ShippingField,
  type ShippingValues,
} from '@/features/quotes/utils/order-shipping';
import { isApiError } from '@/lib/api';
import { invalidFields } from '@/shared/utils/api-validation';
import { phoneDigits, phoneDisplay } from '@/shared/utils/phone';
import type {
  CreateAddressBody,
  SavedAddress,
  UpdateAddressBody,
} from '../api/addresses-api';

/** 서버 검증과 같은 한도 (docs/api.md 2장 배송지. 앞뒤 공백을 뺀 길이) */
export const ADDRESS_LABEL_MAX = 30;

/** 배송지 추가 · 수정 창의 칸. 받는 분 · 주소 칸은 주문의 받는 분 · 배송과 같다 */
export type AddressValues = ShippingValues & { label: string };
export type AddressField = ShippingField | 'label';

/** 화면 위에서 아래 순서. 제출할 때 이 순서로 첫 오류 칸에 포커스한다 */
export const ADDRESS_FIELDS: readonly AddressField[] = [
  'label',
  ...SHIPPING_FIELDS,
];

export const EMPTY_ADDRESS: AddressValues = {
  label: '',
  recipientName: '',
  phone: '',
  postalCode: '',
  address1: '',
  address2: '',
  note: '',
};

/** 저장한 배송지 → 받는 분 · 배송 칸 값. 연락처는 읽기 쉽게 하이픈을 넣는다 */
export function addressShipping(address: SavedAddress): ShippingValues {
  return {
    recipientName: address.recipientName,
    phone: phoneDisplay(address.phone),
    postalCode: address.postalCode,
    address1: address.address1,
    address2: address.address2,
    note: address.note ?? '',
  };
}

export function addressValues(address: SavedAddress): AddressValues {
  return { label: address.label ?? '', ...addressShipping(address) };
}

export function validateAddress(
  values: AddressValues,
  manualAddress = false,
): FieldErrors<AddressField> {
  const errors: FieldErrors<AddressField> = validateShipping(
    values,
    manualAddress,
  );
  if (values.label.trim().length > ADDRESS_LABEL_MAX)
    errors.label = SHIPPING_MESSAGES.tooLong(ADDRESS_LABEL_MAX);
  return errors;
}

/** POST /me/addresses 본문. 비운 이름 · 배송 요청은 보내지 않는다 */
export function createAddressBody(
  values: AddressValues,
  isDefault: boolean,
): CreateAddressBody {
  const label = values.label.trim();
  return {
    ...shippingBody(values),
    ...(label && { label }),
    ...(isDefault && { isDefault: true }),
  };
}

/** PATCH /me/addresses/{addressId} 본문. 폼의 칸을 모두 보내고, 비운 이름 · 배송 요청은 null로 지운다 */
export function updateAddressBody(
  values: AddressValues,
  makeDefault: boolean,
): UpdateAddressBody {
  return {
    recipientName: values.recipientName.trim(),
    phone: values.phone.trim(),
    postalCode: values.postalCode.trim(),
    address1: values.address1.trim(),
    address2: values.address2.trim(),
    label: values.label.trim() || null,
    note: values.note.trim() || null,
    ...(makeDefault && { isDefault: true }),
  };
}

/** 받는 분 · 연락처 · 주소가 같은 저장한 배송지 (배송지 이름 · 배송 요청은 보지 않는다). 없으면 undefined */
export function matchingAddress(
  values: ShippingValues,
  addresses: readonly SavedAddress[],
): SavedAddress | undefined {
  const same = (a: string, b: string) => a.trim() === b.trim();
  return addresses.find(
    (address) =>
      same(address.recipientName, values.recipientName) &&
      phoneDigits(address.phone) === phoneDigits(values.phone) &&
      same(address.postalCode, values.postalCode) &&
      same(address.address1, values.address1) &&
      same(address.address2, values.address2),
  );
}

/** 목록 한 줄의 주소: (우편번호) 주소 상세 주소 */
export function addressLine(
  address: Pick<SavedAddress, 'address1' | 'address2'>,
): string {
  return [address.address1, address.address2]
    .map((part) => part.trim())
    .filter(Boolean)
    .join(' ');
}

/** 화면 읽기 프로그램 · 확인 창에서 배송지를 부르는 이름: 배송지 이름이 없으면 받는 분 */
export function addressName(
  address: Pick<SavedAddress, 'label' | 'recipientName'>,
): string {
  return address.label?.trim() || address.recipientName;
}

/**
 * 배송지 추가 · 수정 창의 수집 · 이용 고지 ('보기'로 펼친다, MR 458 리뷰). 받는 분이 본인이 아닐 수도 있는 이름 · 연락처 · 주소를
 * 저장하므로 무엇을 왜 언제까지 두는지 알린다. 고객이 직접 저장하는 기능이라 동의 체크박스는 두지 않는다.
 * 법에서 정한 고지라 해요체가 아닌 문어체로 쓴다. 문구 · 보유 기간은 기업 확인 대상이다 (docs/erd.md 5.14)
 */
export const ADDRESS_PRIVACY_LABEL = '배송지 정보 수집 · 이용 안내';
export const ADDRESS_PRIVACY_ITEMS: readonly PrivacyItem[] = [
  {
    term: '수집 항목',
    detail:
      '필수: 받는 분 이름, 연락처, 우편번호, 주소, 상세 주소. 선택: 배송지 이름, 배송 요청 사항',
  },
  { term: '이용 목적', detail: '주문 시 배송지 입력 및 주문 상품 배송' },
  {
    term: '보유 기간',
    detail: '배송지를 삭제하거나 회원 탈퇴 시까지 보관합니다.',
  },
];

export const ADDRESS_MESSAGES = {
  loadFailed: '배송지를 불러오지 못했어요.',
  saveFailed: '저장하지 못했어요. 잠시 후 다시 시도해주세요.',
  deleteFailed: '삭제하지 못했어요. 잠시 후 다시 시도해주세요.',
  defaultFailed: '기본 배송지를 바꾸지 못했어요. 잠시 후 다시 시도해주세요.',
  limit: (limit: number) =>
    `배송지는 ${limit}개까지 저장할 수 있어요. 쓰지 않는 배송지를 삭제해주세요.`,
  gone: '이미 삭제한 배송지예요. 목록을 다시 확인해주세요.',
} as const;

export type AddressSaveFailure =
  { fields: FieldErrors<AddressField> } | { message: string; gone?: boolean };

/**
 * 저장 실패를 칸 오류(400 `details.fields[].path`) 또는 창 안 안내로 바꾼다.
 * 배송지 API의 칸 경로는 'phone'처럼 묶음 없이 오므로 주문의 'shipping.phone' 꼴로 맞춰 같은 문구를 쓴다
 */
export function addressSaveFailure(
  error: unknown,
  manualAddress: boolean,
  limit: number,
): AddressSaveFailure {
  const paths = invalidFields(error);
  const fields: FieldErrors<AddressField> = shippingServerErrors(
    paths.map((path) => `shipping.${path}`),
    manualAddress,
  );
  if (paths.includes('label'))
    fields.label = SHIPPING_MESSAGES.tooLong(ADDRESS_LABEL_MAX);
  if (Object.keys(fields).length > 0) return { fields };
  if (isApiError(error, 'ADDRESS_LIMIT_REACHED'))
    return { message: ADDRESS_MESSAGES.limit(limit) };
  if (isApiError(error, 'NOT_FOUND'))
    return { message: ADDRESS_MESSAGES.gone, gone: true };
  return { message: ADDRESS_MESSAGES.saveFailed };
}
