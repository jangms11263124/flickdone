import { isApiError } from '@/lib/api/api-error';

/** 검토 큐 화면이 구분해 안내하는 조회 실패 종류 */
export type ReviewErrorKind =
  'unauthorized' | 'forbidden' | 'notFound' | 'failed';

/**
 * 401은 토큰 갱신까지 실패한 경우다(만료되면 세션 저장소가 로그인 화면으로 보낸다).
 * 403은 OPERATOR·ADMIN이 아닌 계정, 404는 없거나 지워진 검토 건이다.
 * 그 밖(서버 오류·네트워크 끊김)은 다시 시도하면 풀릴 수 있다.
 */
export function reviewErrorKind(error: unknown): ReviewErrorKind {
  if (isApiError(error)) {
    if (error.status === 401) return 'unauthorized';
    if (error.status === 403) return 'forbidden';
    if (error.status === 404) return 'notFound';
  }
  return 'failed';
}
