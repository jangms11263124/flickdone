/** 이메일 길이 한도. 서버 검증과 같다 (docs/api.md 2장 POST /auth/signup) */
export const EMAIL_MAX = 255;

export const INVALID_EMAIL_MESSAGE = '이메일 주소를 정확하게 입력해주세요.';

// 형식만 대략 본다. 더 엄격한 서버 검증(예약 도메인, 연속 점 등)에 걸리면 400 VALIDATION_FAILED가 오고,
// 화면은 invalidFields로 그 칸의 오류로 보여 준다
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** 앞뒤 공백을 뺀 값이 이메일 모양인가. 길이 한도는 EMAIL_MAX로 따로 본다 */
export function isEmailFormat(value: string): boolean {
  return EMAIL_PATTERN.test(value);
}
