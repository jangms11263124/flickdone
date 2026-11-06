import { NETWORK_ERROR, isApiError } from '@/lib/api';
import { invalidFields } from '@/shared/utils/api-validation';
import {
  EMAIL_MAX,
  INVALID_EMAIL_MESSAGE,
  isEmailFormat,
} from '@/shared/utils/email';
import type { AdminUserInvite } from '../api/admin-users-api';

export const NAME_MAX = 100;

/** 초대할 수 있는 역할. 고객 계정은 초대하지 않는다 */
export const INVITE_ROLES = ['OPERATOR', 'ADMIN'] as const;
export type InviteRole = (typeof INVITE_ROLES)[number];

export type InviteForm = { email: string; name: string; role: InviteRole };
export type InviteFormErrors = { email?: string; name?: string };

export const EMPTY_INVITE_FORM: InviteForm = {
  email: '',
  name: '',
  role: 'OPERATOR',
};

export function validateInvite(form: InviteForm): InviteFormErrors {
  const errors: InviteFormErrors = {};
  const email = form.email.trim();
  if (!email) errors.email = '이메일을 입력해주세요.';
  else if (email.length > EMAIL_MAX)
    errors.email = `이메일은 ${EMAIL_MAX}자까지 쓸 수 있어요.`;
  else if (!isEmailFormat(email)) errors.email = INVALID_EMAIL_MESSAGE;
  if (form.name.trim().length > NAME_MAX)
    errors.name = `이름은 ${NAME_MAX}자까지 쓸 수 있어요.`;
  return errors;
}

/** 앞뒤 공백은 지우고, 이름을 비워 두면 보내지 않는다(서버는 빈 이름을 받지 않는다) */
export function buildInviteRequest(form: InviteForm): AdminUserInvite {
  const name = form.name.trim();
  return {
    email: form.email.trim(),
    role: form.role,
    ...(name ? { name } : {}),
  };
}

export type InviteFailure = {
  message: string;
  /** 입력 칸에 붙일 오류(이메일 중복, 서버가 거절한 칸). 없으면 대화상자 위쪽에 알린다 */
  field?: 'email' | 'name';
  /** 서버에 닿았는지 알 수 없어 계정이 만들어졌을 수 있다. 목록을 다시 불러와 확인해야 한다 */
  uncertain?: boolean;
};

/** 초대 실패를 관리자 문구로 바꾼다 (docs/api.md 9장 invite, 11장 에러 코드) */
export function inviteFailure(error: unknown): InviteFailure {
  if (isApiError(error, 'EMAIL_ALREADY_EXISTS'))
    return {
      field: 'email',
      message:
        '이미 가입했거나 초대한 이메일이에요. 초대 대기 계정이면 목록에서 다시 보낼 수 있어요.',
    };
  if (isApiError(error, 'VALIDATION_FAILED')) {
    // 프론트 검사를 통과해도 서버가 더 엄격하다(예약 도메인, 연속 점 등). 틀린 칸을 알려 준다
    const fields = invalidFields(error);
    if (fields.includes('email'))
      return { field: 'email', message: INVALID_EMAIL_MESSAGE };
    if (fields.includes('name'))
      return {
        field: 'name',
        message: `이름은 1자 이상 ${NAME_MAX}자까지 쓸 수 있어요.`,
      };
    return { message: '입력한 내용을 확인해주세요.' };
  }
  if (isApiError(error) && error.status === 403)
    return { message: '운영자 초대는 관리자만 할 수 있어요.' };
  if (isApiError(error) && error.status === 401)
    return { message: '로그인이 만료됐어요. 다시 로그인해주세요.' };
  if (isApiError(error, NETWORK_ERROR))
    return {
      uncertain: true,
      message:
        '초대 결과를 확인하지 못했어요. 목록을 다시 불러와 초대됐는지 확인해주세요.',
    };
  return { message: '초대하지 못했어요. 잠시 후 다시 시도해주세요.' };
}

export type ReinviteFailure = {
  message: string;
  /** 서버 상태가 화면과 달라졌다(이미 수락·삭제). 목록을 다시 불러와야 한다 */
  outdated: boolean;
};

/** 재발송 실패를 관리자 문구로 바꾼다 (docs/api.md 9장 reinvite) */
export function reinviteFailure(
  error: unknown,
  email: string,
): ReinviteFailure {
  if (isApiError(error, 'INVALID_STATUS_TRANSITION'))
    return {
      outdated: true,
      message: `${email}은(는) 초대 대기 상태가 아니에요. 목록을 새로 불러왔어요.`,
    };
  if (isApiError(error, 'NOT_FOUND'))
    return {
      outdated: true,
      message: `${email} 계정을 찾을 수 없어요. 목록을 새로 불러왔어요.`,
    };
  if (isApiError(error) && error.status === 403)
    return {
      outdated: false,
      message: '초대 재발송은 관리자만 할 수 있어요.',
    };
  if (isApiError(error) && error.status === 401)
    return {
      outdated: false,
      message: '로그인이 만료됐어요. 다시 로그인해주세요.',
    };
  return {
    outdated: false,
    message: `${email}에 초대 메일을 다시 보내지 못했어요. 잠시 후 다시 시도해주세요.`,
  };
}
