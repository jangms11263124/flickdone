export type UserRole = 'CUSTOMER' | 'OPERATOR' | 'ADMIN';

/** GET /me 응답 (docs/api.md 2장) */
export type SessionUser = {
  publicId: string;
  email: string;
  role: UserRole;
  name: string | null;
  companyName: string | null;
  phone: string | null;
};

/** loading: 앱을 연 뒤 refresh 쿠키로 로그인 상태를 되살리는 중 */
export type SessionStatus = 'loading' | 'authenticated' | 'guest';
