import type { BadgeTone } from '@/components/ui/badge';
import type { AdminUser } from '../api/admin-users-api';

export const USER_ROLES = ['CUSTOMER', 'OPERATOR', 'ADMIN'] as const;
export const USER_STATUSES = ['INVITED', 'ACTIVE', 'DISABLED'] as const;

/** 역할은 코드가 아니라 한글로 보인다 */
export const USER_ROLE_LABEL: Record<AdminUser['role'], string> = {
  CUSTOMER: '고객',
  OPERATOR: '운영자',
  ADMIN: '관리자',
};

/**
 * 계정 상태. INVITED는 초대 메일을 보냈지만 아직 수락하지 않은 계정이다
 * (초대 만료 시각은 응답에 없어 만료 여부는 보이지 않는다)
 */
export const USER_STATUS_DISPLAY: Record<
  AdminUser['status'],
  { label: string; tone: BadgeTone }
> = {
  INVITED: { label: '초대 대기', tone: 'info' },
  ACTIVE: { label: '사용 중', tone: 'success' },
  DISABLED: { label: '비활성', tone: 'neutral' },
};
