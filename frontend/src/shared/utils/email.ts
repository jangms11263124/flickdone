/** 이메일 길이 한도. 서버 검증과 같다 (docs/api.md 2장 POST /auth/signup) */
export const EMAIL_MAX = 255;

export const INVALID_EMAIL_MESSAGE = '이메일 주소를 정확하게 입력해주세요.';

// 공백과 @가 없는 한 덩어리. 앞뒤가 겹치지 않아 긴 입력에서도 한 번만 훑는다
const EMAIL_PART = /^[^\s@]+$/;

/**
 * 앞뒤 공백을 뺀 값이 이메일 모양인가(이름@도메인.끝). 길이 한도는 EMAIL_MAX로 따로 보고, 넘는 값은 모양을 보지 않고 거절한다.
 * 형식만 대략 본다. 더 엄격한 서버 검증(예약 도메인, 연속 점 등)에 걸리면 400 VALIDATION_FAILED가 오고,
 * 화면은 invalidFields로 그 칸의 오류로 보여 준다
 */
export function isEmailFormat(value: string): boolean {
  if (value.length > EMAIL_MAX) return false;
  const at = value.indexOf('@');
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  if (at < 0 || !EMAIL_PART.test(local) || !EMAIL_PART.test(domain)) {
    return false;
  }
  // 도메인의 첫 글자 · 끝 글자가 아닌 자리에 점이 있어야 한다(b.c는 되고 .bc · bc.는 안 된다)
  return domain.slice(1, -1).includes('.');
}
