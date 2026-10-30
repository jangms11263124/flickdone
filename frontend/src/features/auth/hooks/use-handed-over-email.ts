import { useEffect, useSyncExternalStore } from 'react';
import { clearLoginEmail, readLoginEmail } from '../utils/login-email';

// 탭 저장소는 바뀌어도 알려 주지 않는다. 화면을 처음 그릴 때 한 번 읽으면 된다
const subscribeNever = () => () => {};
const serverEmail = () => '';

/**
 * 가입 화면에서 넘겨받은 이메일 (login-email). 서버에서 그린 화면과 달라지지 않게 서버에서는 빈 문자열이고,
 * 브라우저에서 그린 뒤 값이 들어온다. 읽은 값은 지워서 다음에 로그인 화면을 열 때 다시 채우지 않는다
 */
export function useHandedOverEmail(): string {
  const email = useSyncExternalStore(
    subscribeNever,
    readLoginEmail,
    serverEmail,
  );
  useEffect(() => {
    if (email) clearLoginEmail();
  }, [email]);
  return email;
}
