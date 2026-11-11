/**
 * 연락처 규칙 한 곳 (S15P31D110-327). 주문의 받는 분 연락처(order-shipping.ts)와 내 정보 연락처(profile-form.ts)가 같이 쓴다.
 * 내 정보에 저장한 번호가 주문 화면에 미리 채워져 막히지 않도록 두 곳이 같은 규칙이어야 한다
 */

/** 주문 검증과 같은 한도 (docs/api.md 7장 POST /orders shipping.phone. 앞뒤 공백을 뺀 길이) */
export const PHONE_MAX = 13;

/** 문구는 토스 UX 라이팅을 따른다: 할 일만 짧게 */
export const PHONE_FORMAT_MESSAGE = '연락처를 정확히 입력해주세요.';

// 서버와 같은 규칙: 휴대폰(010 · 011 · 016 ~ 019) · 서울 02 · 지역 0[3-6][1-5] · 인터넷 전화 070, 하이픈 허용
const PHONE_PATTERN = /^(01[016789]|02|0[3-6][1-5]|070)-?\d{3,4}-?\d{4}$/;

/** 앞뒤 공백을 뺀 값이 연락처 모양인가. 빈 값은 false라 '입력해주세요'는 부르는 쪽이 따로 본다 */
export function isPhoneFormat(value: string): boolean {
  return PHONE_PATTERN.test(value);
}
