import { NETWORK_ERROR, isApiError } from '@/lib/api';
import type { AdminUser, AdminUserUpdate } from '../api/admin-users-api';
import { USER_ROLE_LABEL } from './user-display';

/** 관리 대화상자에서 고를 수 있는 역할·상태. 고객 ↔ 직원 변경과 초대 대기로 바꾸는 것은 서버가 막는다 */
export const STAFF_ROLES = ['OPERATOR', 'ADMIN'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];
export type EditableStatus = 'ACTIVE' | 'DISABLED';

export type UserUpdateForm = {
  role: StaffRole;
  /** INVITED 계정은 '초대 대기'를 그대로 두거나 비활성으로만 바꾼다 */
  status: AdminUser['status'];
};

/** 이 계정에 관리(역할·상태 변경)를 보일지: 직원 계정이고 내 계정이 아닐 때 */
export function canManage(user: AdminUser, myPublicId: string | undefined) {
  return user.role !== 'CUSTOMER' && user.publicId !== myPublicId;
}

export function initialUpdateForm(user: AdminUser): UserUpdateForm {
  return {
    role: user.role === 'ADMIN' ? 'ADMIN' : 'OPERATOR',
    status: user.status,
  };
}

/** 상태 칸에서 고를 수 있는 값. 지금 상태는 늘 들어 있고, 초대 대기로는 바꿀 수 없다 */
export function statusChoices(user: AdminUser): AdminUser['status'][] {
  if (user.status === 'INVITED') return ['INVITED', 'DISABLED'];
  return ['ACTIVE', 'DISABLED'];
}

/** 바뀐 것만 보낸다. 바뀐 것이 없으면 null (저장 버튼을 막는다) */
export function buildUpdateRequest(
  user: AdminUser,
  form: UserUpdateForm,
): AdminUserUpdate | null {
  const body: AdminUserUpdate = {};
  if (form.role !== user.role) body.role = form.role;
  if (form.status !== user.status && form.status !== 'INVITED')
    body.status = form.status;
  return body.role || body.status ? body : null;
}

/** 변경 결과 알림. 재활성화한 초대 계정이 INVITED로 돌아오면 재초대를 안내한다 */
export function updateNotice(
  before: AdminUser,
  after: AdminUser,
  body: AdminUserUpdate,
): string {
  const who = after.email;
  const parts: string[] = [];
  if (body.role)
    parts.push(
      `${who}의 역할을 ${USER_ROLE_LABEL[after.role]}(으)로 바꿨어요.`,
    );
  if (body.status === 'DISABLED') parts.push(`${who} 계정을 비활성화했어요.`);
  if (body.status === 'ACTIVE') {
    parts.push(
      after.status === 'INVITED'
        ? `${who} 계정을 초대 대기로 되돌렸어요. 비밀번호를 설정한 적이 없어서 초대 메일을 다시 보내야 해요.`
        : `${who} 계정을 다시 활성화했어요.`,
    );
  }
  // 로그인이 풀리는 변경만 알린다. 수락 전 계정은 로그인한 적이 없고,
  // 초대 대기로 돌아온 계정은 비밀번호가 없어 로그인할 수 없다
  if (
    before.status !== 'INVITED' &&
    after.status !== 'INVITED' &&
    parts.length > 0
  )
    parts.push('이 계정은 다시 로그인해야 해요.');
  return parts.join(' ');
}

export type UpdateFailure = {
  message: string;
  /** 서버 상태가 화면과 달라졌다(이미 바뀜·삭제). 대화상자를 닫고 목록을 다시 불러와야 한다 */
  outdated?: boolean;
  /** 서버에 닿았는지 알 수 없어 바뀌었을 수 있다. 목록을 다시 불러와 확인해야 한다 */
  uncertain?: boolean;
};

/** 변경 실패를 관리자 문구로 바꾼다 (docs/api.md 9장 PATCH /admin/users/{userId}, 11장 에러 코드) */
export function updateFailure(error: unknown, email: string): UpdateFailure {
  if (isApiError(error, 'LAST_ADMIN'))
    return {
      message: '자기 자신이나 마지막 활성 관리자의 역할·상태는 바꿀 수 없어요.',
    };
  if (isApiError(error, 'ROLE_CHANGE_NOT_ALLOWED'))
    return {
      message: '고객과 직원 사이에는 역할을 바꿀 수 없어요.',
      outdated: true,
    };
  if (isApiError(error, 'INVALID_STATUS_TRANSITION'))
    return {
      message: `${email}은(는) 초대 수락 전이라 활성화할 수 없어요. 목록을 새로 불러왔어요.`,
      outdated: true,
    };
  if (isApiError(error, 'NOT_FOUND'))
    return {
      message: `${email} 계정을 찾을 수 없어요. 목록을 새로 불러왔어요.`,
      outdated: true,
    };
  if (isApiError(error, 'VALIDATION_FAILED'))
    return { message: '바꿀 내용을 확인해주세요.' };
  if (isApiError(error) && error.status === 403)
    return { message: '역할과 상태는 관리자만 바꿀 수 있어요.' };
  if (isApiError(error) && error.status === 401)
    return { message: '로그인이 만료됐어요. 다시 로그인해주세요.' };
  if (isApiError(error, NETWORK_ERROR))
    return {
      uncertain: true,
      message:
        '변경 결과를 확인하지 못했어요. 목록을 다시 불러와 바뀌었는지 확인해주세요.',
    };
  return { message: '변경하지 못했어요. 잠시 후 다시 시도해주세요.' };
}
