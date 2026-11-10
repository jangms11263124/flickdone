/** 작품 번호 범위 (docs/api.md 15장) */
export const EXHIBIT_NUMBER_MAX = 9999;

const DIGITS: Record<string, number> = {
  영: 0,
  공: 0,
  일: 1,
  이: 2,
  삼: 3,
  사: 4,
  오: 5,
  육: 6,
  륙: 6,
  칠: 7,
  팔: 8,
  구: 9,
};
const UNITS: Record<string, number> = { 십: 10, 백: 100, 천: 1000 };
const KOREAN_RUN = /[영공일이삼사오육륙칠팔구십백천]+/;

const inRange = (value: number) =>
  Number.isInteger(value) && value >= 1 && value <= EXHIBIT_NUMBER_MAX
    ? value
    : null;

/** 입력칸 값. 숫자만(앞자리 0 허용, 007 = 7), 1~9999가 아니면 null */
export function parseTypedNumber(text: string): number | null {
  const trimmed = text.trim();
  return /^\d{1,8}$/.test(trimmed) ? inRange(Number(trimmed)) : null;
}

/**
 * 음성 인식 결과에서 작품 번호를 찾는다. 브라우저는 보통 "12번"처럼 숫자로 주지만
 * "십이 번"·"삼천이백오십칠"처럼 한자어 수로 줄 때도 있다. 숫자가 있으면 숫자를 먼저 본다.
 * shortcut: 고유어 수("열두 번")는 읽지 않는다, 인식 결과에 자주 나오면 추가
 */
export function parseSpokenNumber(text: string): number | null {
  const compact = text.replaceAll(/\s+/g, '');
  const digits = /\d+/.exec(compact)?.[0];
  if (digits) return digits.length > 8 ? null : inRange(Number(digits));
  const run = KOREAN_RUN.exec(compact)?.[0];
  return run ? inRange(sinoKorean(run)) : null;
}

/** "삼천이백오십칠" → 3257, "십이" → 12, "일이" → 12(숫자를 하나씩 말함). 읽을 수 없으면 NaN */
function sinoKorean(run: string): number {
  if (![...run].some((char) => char in UNITS))
    return Number([...run].map((char) => DIGITS[char]).join(''));
  let total = 0;
  let pending: number | null = null;
  let lastUnit = Infinity;
  for (const char of run) {
    const unit = UNITS[char];
    if (unit === undefined) {
      if (pending !== null) return Number.NaN; // "이삼십"처럼 숫자가 이어짐
      pending = DIGITS[char] ?? Number.NaN;
      continue;
    }
    if (unit >= lastUnit) return Number.NaN; // "십백"처럼 단위 순서가 틀림
    total += (pending ?? 1) * unit;
    pending = null;
    lastUnit = unit;
  }
  return total + (pending ?? 0);
}
