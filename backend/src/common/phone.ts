import { z } from 'zod';

/**
 * 연락처 규칙 한 곳. 주문의 받는 분 연락처와 회원 연락처(가입 · 내 정보)가 같이 쓴다.
 * 내 정보 번호가 주문 화면에 미리 채워져 막히지 않도록 같은 규칙이어야 한다 (FE shared/utils/phone.ts와 같음, 2차 QA 24)
 * 휴대폰(010 · 011 · 016~019), 서울 02, 지역 0[3-6][1-5], 인터넷 전화 070. 하이픈은 있어도 없어도 된다
 */
export const PHONE_PATTERN =
  /^(01[016789]|02|0[3-6][1-5]|070)-?\d{3,4}-?\d{4}$/;

/**
 * 저장한 연락처를 읽기 쉬운 꼴로 ('01012345678' → '010-1234-5678'). 문서 · 화면 표기용 (5차 QA 2번).
 * 연락처 모양이 아니면 받은 그대로 둔다 (FE shared/utils/phone.ts phoneDisplay와 같음)
 */
export function phoneText(phone: string): string {
  const value = phone.trim();
  if (!PHONE_PATTERN.test(value)) return value;
  const digits = value.replace(/\D/g, '');
  const area = digits.startsWith('02') ? 2 : 3;
  const rest = digits.slice(area);
  const middle = rest.length - 4;
  return `${digits.slice(0, area)}-${rest.slice(0, middle)}-${rest.slice(middle)}`;
}

/** 앞뒤 공백을 빼고 형식을 본 연락처 (저장 꼴은 부르는 쪽이 정한다) */
export const phoneSchema = () =>
  z.string().trim().regex(PHONE_PATTERN, '전화번호 형식이 아닙니다');
