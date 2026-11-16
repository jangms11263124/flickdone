/**
 * 연락처 규칙 한 곳 (S15P31D110-327). 주문의 받는 분 연락처(order-shipping.ts)와 내 정보 연락처(profile-form.ts)가 같이 쓴다.
 * 내 정보에 저장한 번호가 주문 화면에 미리 채워져 막히지 않도록 두 곳이 같은 규칙이어야 한다
 */

/** 주문 검증과 같은 한도 (docs/api.md 7장 POST /orders shipping.phone. 앞뒤 공백을 뺀 길이) */
export const PHONE_MAX = 13;

/** 문구는 토스 UX 라이팅을 따른다: 할 일만 짧게. 어떻게 쓰는지 몰라 막히지 않게 예시를 붙인다 (QA) */
export const PHONE_FORMAT_MESSAGE =
  '연락처를 정확히 입력해주세요. 예: 010-1234-5678';

// 서버와 같은 규칙: 휴대폰(010 · 011 · 016 ~ 019) · 서울 02 · 지역 0[3-6][1-5] · 인터넷 전화 070, 하이픈 허용
const PHONE_PATTERN = /^(01[016789]|02|0[3-6][1-5]|070)-?\d{3,4}-?\d{4}$/;

/**
 * 입력하는 동안 하이픈을 넣는다 (QA: 하이픈이 자동으로 들어가지 않음).
 * 숫자만 남겨 지역 번호(02는 2자리, 나머지 3자리) · 가운데(3~4자리) · 끝 4자리로 나눈다.
 * 연락처 모양이 아닌 숫자(0으로 시작하지 않음 등)도 같은 자리에서 끊을 뿐 막지 않는다. 막는 것은 isPhoneFormat이다
 */
export function formatPhoneInput(value: string): string {
  const area = value.replace(/\D/g, '').startsWith('02') ? 2 : 3;
  const digits = value.replace(/\D/g, '').slice(0, area + 8);
  const head = digits.slice(0, area);
  const rest = digits.slice(area);
  if (!rest) return head;
  if (rest.length <= 3) return `${head}-${rest}`;
  if (rest.length <= 7) return `${head}-${rest.slice(0, 3)}-${rest.slice(3)}`;
  return `${head}-${rest.slice(0, 4)}-${rest.slice(4)}`;
}

/**
 * 저장된 연락처를 읽기 쉬운 꼴로 ('01012345678' → '010-1234-5678'). 예전에 하이픈 없이 저장한 번호도 같은 꼴로 보인다 (5차 QA 1번).
 * 연락처 모양이 아니면 받은 그대로 둔다(잘못 끊어 보이는 것보다 낫다)
 */
export function phoneDisplay(value: string): string {
  const trimmed = value.trim();
  return isPhoneFormat(trimmed) ? formatPhoneInput(trimmed) : trimmed;
}

/** 하이픈 · 공백을 뺀 숫자만. 같은 번호인지 비교할 때 쓴다 */
export function phoneDigits(value: string): string {
  return value.replace(/\D/g, '');
}

/** 앞뒤 공백을 뺀 값이 연락처 모양인가. 빈 값은 false라 '입력해주세요'는 부르는 쪽이 따로 본다 */
export function isPhoneFormat(value: string): boolean {
  return PHONE_PATTERN.test(value);
}
