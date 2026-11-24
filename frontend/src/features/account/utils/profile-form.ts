import type { SessionUser } from '@/features/auth/types/session';
import {
  nameError,
  phoneError,
  type FieldErrors,
} from '@/features/auth/utils/auth-validation';
import type { ApiRequestBody } from '@/shared/types/api';
import { phoneDigits, phoneDisplay } from '@/shared/utils/phone';

/**
 * 이름은 서버 검증과 같은 한도 (docs/api.md 2장 PATCH /me. 앞뒤 공백을 뺀 길이).
 * 연락처는 주문의 받는 분 연락처를 미리 채우는 데 쓰여(order-shipping.ts initialShipping) 주문과 같은 한도 · 규칙(shared/utils/phone)을 쓴다.
 * 가입과 같은 검사(auth-validation nameError · phoneError)를 쓴다 (2차 QA 24)
 */
export { NAME_MAX } from '@/features/auth/utils/auth-validation';
export { PHONE_FORMAT_MESSAGE, PHONE_MAX } from '@/shared/utils/phone';

export type ProfileValues = { name: string; phone: string };
export type ProfileField = keyof ProfileValues;
/** 화면 위에서 아래 순서. 제출할 때 이 순서로 첫 오류 칸에 포커스한다 */
export const PROFILE_FIELDS: readonly ProfileField[] = ['name', 'phone'];

export type ProfilePatch = ApiRequestBody<'/me', 'patch'>;

/** 고치기 칸의 처음 값. 비어 있는 항목(null)은 빈 칸. 연락처는 하이픈을 넣은 꼴로 연다 (5차 QA 1번) */
export function profileValues(
  user: Pick<SessionUser, 'name' | 'phone'>,
): ProfileValues {
  return { name: user.name ?? '', phone: phoneDisplay(user.phone ?? '') };
}

/** 같은 값인가. 연락처는 하이픈만 다르면 같은 번호다(하이픈 없이 저장한 번호를 하이픈 꼴로 열기 때문) */
function sameValue(field: ProfileField, value: string, saved: string | null) {
  return field === 'phone'
    ? phoneDigits(value) === phoneDigits(saved ?? '')
    : value.trim() === (saved ?? '').trim();
}

/**
 * 이름 · 연락처 입력 검증. 둘 다 필수라 비울 수 없다(2차 QA 24). 길이는 입력 칸이 한도(maxLength)로 막는다.
 * 고치지 않은 칸은 보지 않는다. 운영자처럼 이름이 없거나 예전 규칙으로 저장한 번호가 남아 있어도 다른 칸만 고쳐 저장할 수 있게 한다
 */
export function validateProfile(
  values: ProfileValues,
  original?: Pick<SessionUser, 'name' | 'phone'>,
): FieldErrors<ProfileField> {
  const errors: FieldErrors<ProfileField> = {};
  const unchanged = (field: ProfileField) =>
    original !== undefined && sameValue(field, values[field], original[field]);
  const name = unchanged('name') ? undefined : nameError(values.name);
  if (name) errors.name = name;
  const phone = unchanged('phone') ? undefined : phoneError(values.phone);
  if (phone) errors.phone = phone;
  return errors;
}

/**
 * PATCH /me 본문. 바뀐 항목만 보낸다(앞뒤 공백은 뺀다). 비운 칸은 validateProfile이 먼저 막는다.
 * 바뀐 것이 없으면 null (빈 본문은 서버가 400으로 거절한다)
 */
export function profilePatch(
  user: Pick<SessionUser, 'name' | 'phone'>,
  values: ProfileValues,
): ProfilePatch | null {
  const patch: ProfilePatch = {};
  const name = values.name.trim();
  if (name && name !== (user.name ?? '')) patch.name = name;
  const phone = values.phone.trim();
  if (phone && !sameValue('phone', phone, user.phone)) patch.phone = phone;
  return Object.keys(patch).length > 0 ? patch : null;
}
