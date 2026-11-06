import type { SessionUser } from '@/features/auth/types/session';
import type { FieldErrors } from '@/features/auth/utils/auth-validation';
import type { ApiRequestBody } from '@/shared/types/api';

/** 서버 검증과 같은 한도 (docs/api.md 2장 PATCH /me. 앞뒤 공백을 뺀 길이) */
export const NAME_MAX = 100;
export const PHONE_MAX = 30;

export type ProfileValues = { name: string; phone: string };
export type ProfileField = keyof ProfileValues;
/** 화면 위에서 아래 순서. 제출할 때 이 순서로 첫 오류 칸에 포커스한다 */
export const PROFILE_FIELDS: readonly ProfileField[] = ['name', 'phone'];

export type ProfilePatch = ApiRequestBody<'/me', 'patch'>;

// 서버는 형식을 보지 않지만(1 ~ 30자) 연락처 칸에 글자가 들어가지 않게 숫자와 전화번호에 쓰는 기호만 받는다
const PHONE_PATTERN = /^[\d\s+()-]+$/;

/** 문구는 토스 UX 라이팅을 따른다: 할 일만 짧게 */
export const PHONE_FORMAT_MESSAGE = '연락처를 숫자로 입력해주세요.';

/** 고치기 칸의 처음 값. 비어 있는 항목(null)은 빈 칸 */
export function profileValues(
  user: Pick<SessionUser, 'name' | 'phone'>,
): ProfileValues {
  return { name: user.name ?? '', phone: user.phone ?? '' };
}

/**
 * 이름 · 연락처 입력 검증. 둘 다 비워도 된다(비우면 지운다). 길이는 입력 칸이 한도(maxLength)로 막는다
 */
export function validateProfile(
  values: ProfileValues,
): FieldErrors<ProfileField> {
  const errors: FieldErrors<ProfileField> = {};
  const phone = values.phone.trim();
  if (phone && !PHONE_PATTERN.test(phone)) {
    errors.phone = PHONE_FORMAT_MESSAGE;
  }
  return errors;
}

/**
 * PATCH /me 본문. 바뀐 항목만 보내고, 비운 항목은 null로 지운다(앞뒤 공백은 뺀다).
 * 바뀐 것이 없으면 null (빈 본문은 서버가 400으로 거절한다)
 */
export function profilePatch(
  user: Pick<SessionUser, 'name' | 'phone'>,
  values: ProfileValues,
): ProfilePatch | null {
  const patch: ProfilePatch = {};
  const name = values.name.trim() || null;
  if (name !== user.name) patch.name = name;
  const phone = values.phone.trim() || null;
  if (phone !== user.phone) patch.phone = phone;
  return Object.keys(patch).length > 0 ? patch : null;
}
