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
const KOREAN = '영공일이삼사오육륙칠팔구십백천';
// 낱말 처음부터 "번" 앞까지 숫자 글자만 있는 덩어리. lookbehind는 사파리 16.3 이하가 읽지 못해 쓰지 않는다
const NUMBERED = new RegExp(String.raw`(?:^|\s)([${KOREAN}]+|\d+)(\s*)번`, 'g');
const KOREAN_WORD = new RegExp(`^[${KOREAN}]+$`);
// 사파리는 "십이."처럼 문장 부호를 붙여 준다
const PUNCTUATION = /[.,!?~…。、]/g;

// 고유어 수 1~99 ("다섯", "열두 번")
const NATIVE_TENS: Record<string, number> = {
  열: 10,
  스물: 20,
  스무: 20,
  서른: 30,
  마흔: 40,
  쉰: 50,
  예순: 60,
  일흔: 70,
  여든: 80,
  아흔: 90,
};
const NATIVE_ONES: Record<string, number> = {
  하나: 1,
  한: 1,
  둘: 2,
  두: 2,
  셋: 3,
  세: 3,
  넷: 4,
  네: 4,
  다섯: 5,
  여섯: 6,
  일곱: 7,
  여덟: 8,
  아홉: 9,
};
// 문장 속에서는 수로 읽지 않는 짧은 꼴. "네"는 대답이고, "한 번 더 들려줘" · "다시 한 번"은 번호가 아니다
const SHORT_ONES = new Set(['한', '두', '세', '네']);
// "번" 앞에서만 수로 읽는 꼴
const BEFORE_BEON_ONLY = new Set(['스무']);
// 짧은 꼴 + 번, 붙여 말한 "이번"은 그 말만 있을 때만 번호다(뒤에 '째' · '요' · '이요'까지, 리뷰 !414 P2)
const SHORT_ALONE = /^([한두세네이])(\s*)번(?:째)?(?:이?요)?$/;
const NATIVE = new RegExp(
  String.raw`(^|\s)(${Object.keys(NATIVE_TENS).join('|')})?(${Object.keys(NATIVE_ONES).join('|')})?(?=(\s*번)|\s|$)`,
  'g',
);

/** 고유어 수 낱말을 아라비아 숫자로 바꾼다 ("열두 번" → "12 번") */
function nativeToDigits(text: string): string {
  return text.replace(
    NATIVE,
    (match, lead: string, tens?: string, ones?: string, beon?: string) => {
      if (!tens && !ones) return match;
      if (!tens && ones && SHORT_ONES.has(ones)) return match;
      if (!beon && !ones && tens && BEFORE_BEON_ONLY.has(tens)) return match;
      const value =
        (tens ? NATIVE_TENS[tens] : 0) + (ones ? NATIVE_ONES[ones] : 0);
      return `${lead}${value}`;
    },
  );
}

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
 * "십이 번"·"삼천이백오십칠"처럼 한자어 수나 "열두 번"처럼 고유어 수로 줄 때도 있다. 고유어 수는 먼저 숫자로 바꾼다.
 * 앞말("이거"·"오늘")의 글자를 번호로 읽지 않게 띄어쓰기를 지우지 않고 ① "번" 바로 앞 덩어리(여러 개면 마지막)
 * ② 아라비아 숫자(마지막) ③ 숫자 글자로만 된 낱말(이어진 낱말은 합치고, 마지막) 순서로 본다. 못 찾으면 null(다시 말하게 한다)
 * shortcut: 띄어 쓰지 않은 앞말("작품이십이번")은 읽지 못한다, 인식 결과에 자주 나오면 추가
 */
export function parseSpokenNumber(spoken: string): number | null {
  const plain = spoken.replace(PUNCTUATION, ' ').trim();
  const short = SHORT_ALONE.exec(plain);
  // 띄어 쓴 "이 번"은 아래 한자어 수 규칙이 읽는다
  if (short && !(short[1] === '이' && short[2] !== ''))
    return short[1] === '이' ? 2 : NATIVE_ONES[short[1]];
  const text = nativeToDigits(plain);
  const numbered = [...text.matchAll(NUMBERED)]
    // 문장 속 붙여 쓴 "이번"("이번 작품" · "이번에")은 번호가 아니다
    .findLast(([, run, space]) => !(run === '이' && space === ''))?.[1];
  if (numbered) return parseRun(numbered);
  const digits = text.match(/\d+/g)?.at(-1);
  if (digits) return parseRun(digits);
  return parseRun(lastKoreanWords(text));
}

/** 숫자 글자로만 된 낱말 가운데 마지막 덩어리. 이어진 낱말은 합친다("삼천 이백" → "삼천이백") */
function lastKoreanWords(text: string): string {
  let last = '';
  let current = '';
  for (const word of text.split(/\s+/)) {
    if (KOREAN_WORD.test(word)) {
      current += word;
      last = current;
    } else {
      current = '';
    }
  }
  return last;
}

function parseRun(run: string): number | null {
  if (!run) return null;
  if (/^\d+$/.test(run)) return run.length > 8 ? null : inRange(Number(run));
  return inRange(sinoKorean(run));
}

/** "삼천이백오십칠" → 3257, "십이" → 12, "일이" → 12(숫자를 하나씩 말함). 읽을 수 없으면 NaN */
function sinoKorean(run: string): number {
  if (![...run].some((char) => char in UNITS))
    return Number([...run].map((char) => DIGITS[char]).join(''));
  let total = 0;
  let pending: number | null = null;
  let lastUnit = Infinity;
  for (const char of run) {
    if (!(char in UNITS)) {
      if (pending !== null) return Number.NaN; // "이삼십"처럼 숫자가 이어짐
      pending = DIGITS[char] ?? Number.NaN;
      continue;
    }
    const unit = UNITS[char];
    if (unit >= lastUnit) return Number.NaN; // "십백"처럼 단위 순서가 틀림
    total += (pending ?? 1) * unit;
    pending = null;
    lastUnit = unit;
  }
  return total + (pending ?? 0);
}
