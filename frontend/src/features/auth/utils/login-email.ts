// 가입 화면에서 "이미 가입한 이메일" 오류의 로그인 링크를 누르면 입력한 이메일을 로그인 칸에 채운다.
// 이메일(개인정보)을 주소에 붙이지 않으려고 이 탭 저장소로 한 번만 넘긴다
const LOGIN_EMAIL_KEY = 'flickdone:login-email';

/** 로그인 화면으로 넘길 이메일을 남긴다 */
export function handOverLoginEmail(email: string): void {
  try {
    globalThis.sessionStorage.setItem(LOGIN_EMAIL_KEY, email);
  } catch {
    // 저장소를 못 쓰면(사생활 보호 모드 등) 로그인 칸이 비어 있을 뿐이다
  }
}

/** 넘겨받은 이메일. 없거나 저장소를 못 쓰면 빈 문자열 */
export function readLoginEmail(): string {
  try {
    return globalThis.sessionStorage.getItem(LOGIN_EMAIL_KEY) ?? '';
  } catch {
    return '';
  }
}

/** 한 번 채웠으면 지운다(다음에 로그인 화면을 열 때 다시 채우지 않게) */
export function clearLoginEmail(): void {
  try {
    globalThis.sessionStorage.removeItem(LOGIN_EMAIL_KEY);
  } catch {
    // 지우지 못해도 같은 탭에서 한 번 더 채워질 뿐이다
  }
}
