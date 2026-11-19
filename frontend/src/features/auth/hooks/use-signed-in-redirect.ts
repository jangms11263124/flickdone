import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { signedInPath } from '../utils/login-redirect';
import { useSession } from './use-session';

/**
 * 로그인·가입 화면에서 로그인 상태가 되면 돌아갈 주소(next)나 역할별 기본 화면으로 보낸다 (signedInPath).
 * 로그인·가입에 성공했을 때와 이미 로그인한 사람이 이 화면에 왔을 때 모두 여기서 옮긴다
 */
export function useSignedInRedirect(next: string | null) {
  const { status, user } = useSession();
  const router = useRouter();

  useEffect(() => {
    if (status !== 'authenticated' || !user) return;
    router.replace(signedInPath(next, user.role));
  }, [status, user, next, router]);

  return status === 'authenticated';
}
