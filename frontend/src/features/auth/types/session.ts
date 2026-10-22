import type { ApiResponse } from '@/shared/types/api';

/** GET /me 응답 (백엔드 OpenAPI 명세에서 생성) */
export type SessionUser = ApiResponse<'/me', 'get'>;

export type UserRole = SessionUser['role'];

/** loading: 앱을 연 뒤 refresh 쿠키로 로그인 상태를 되살리는 중 */
export type SessionStatus = 'loading' | 'authenticated' | 'guest';
