import { useSessionStore } from '../stores/session-store';

/** 로그인 상태와 사용자(역할 포함). 고객 헤더·백오피스(S15P31D110-55)에서 쓴다 */
export function useSession() {
  const status = useSessionStore((state) => state.status);
  const user = useSessionStore((state) => state.user);
  return { status, user };
}
