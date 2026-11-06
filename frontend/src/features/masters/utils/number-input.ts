const DECIMAL = /^\d+(\.\d+)?$/;

/** 숫자 입력 규칙. 범위·자릿수는 서버 검증(backend/src/policy/policy.schema.ts)과 같게 맞춘다 */
export type NumberRule = {
  /** 오류 문구 앞에 붙일 위치 설명(예: '2번째 줄 레이어 두께') */
  prefix?: string;
  /** 이 값보다 커야 함(포함하지 않음). 없으면 0 이상 */
  moreThan?: number;
  max?: number;
  /** 소수 자릿수 상한 */
  digits?: number;
  integer?: boolean;
};

/**
 * 금액(원) 입력 상한 2,147,483,647.
 * - 재질 단가·후공정 비용: 컬럼이 Postgres `integer`(backend/src/db/schema/master.ts)라서 이보다 큰 값은
 *   서버 검증(`z.int()`, 약 9천조까지 통과)을 지나도 저장 단계에서 500이 난다. 서버 검증이 좁혀지기 전까지 화면이 먼저 막는다.
 * - 단가 정책(최소 주문 금액 등): 값이 jsonb로 저장되고 견적·주문 합계도 bigint라 이 한계 때문에 500이 나지는 않는다.
 *   터무니없는 값을 막는 화면 한도로만 같은 상한을 쓴다.
 */
export const MAX_KRW = 2_147_483_647;

const NUMBER_TEXT = new Intl.NumberFormat('ko-KR', {
  maximumFractionDigits: 3,
});

/** 금액 칸 안내 문구 (입력하기 전에 상한을 알 수 있게) */
export const KRW_HINT = `소수 없이 정수로, 최대 ${NUMBER_TEXT.format(MAX_KRW)}원까지 입력할 수 있어요.`;

/** 소수 자릿수가 digits 이하인지 (0.1 + 0.2 같은 부동소수 오차는 무시) */
function withinDecimals(value: number, digits: number): boolean {
  const scaled = value * 10 ** digits;
  return Math.abs(scaled - Math.round(scaled)) < 1e-9;
}

/** 입력 글자를 숫자로 바꾼다. 규칙을 어기면 오류 문구를 돌려준다. 부호·지수·천 단위 쉼표는 받지 않는다 */
export function numberError(
  text: string,
  rule: NumberRule = {},
): number | string {
  const fail = (message: string) =>
    rule.prefix ? `${rule.prefix}: ${message}` : message;
  const value = text.trim();
  if (!DECIMAL.test(value)) return fail('0 이상의 숫자로 입력해주세요.');
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fail('0 이상의 숫자로 입력해주세요.');
  if (rule.integer && !Number.isInteger(parsed)) {
    return fail('소수 없이 정수로 입력해주세요.');
  }
  if (rule.moreThan !== undefined && parsed <= rule.moreThan) {
    return fail(`${rule.moreThan}보다 큰 값을 입력해주세요.`);
  }
  if (rule.max !== undefined && parsed > rule.max) {
    // 큰 금액은 천 단위로 끊어 읽기 쉽게 보인다 (2,147,483,647)
    return fail(`${NUMBER_TEXT.format(rule.max)} 이하로 입력해주세요.`);
  }
  if (rule.digits !== undefined && !withinDecimals(parsed, rule.digits)) {
    return fail(`소수 ${rule.digits}자리까지 입력할 수 있어요.`);
  }
  return parsed;
}

/**
 * 비율(0.35)을 입력 칸에 보일 퍼센트 글자('35')로 바꾼다.
 * 0.35 * 100 같은 부동소수 오차는 소수 4자리로 반올림해서 없앤다.
 */
export function percentText(ratio: number): string {
  return String(Number((ratio * 100).toFixed(4)));
}

/** 퍼센트 값(35)을 서버가 받는 비율(0.35)로 바꾼다. 퍼센트는 소수 4자리까지만 받으므로 비율은 6자리면 정확하다 */
export function ratioFromPercent(percent: number): number {
  return Number((percent / 100).toFixed(6));
}

export const CODE_PATTERN = /^[A-Z0-9_]{1,32}$/;
export const CODE_HINT = '대문자·숫자·밑줄(_)로 32자 이내';
export const NAME_MAX = 100;
export const NOTE_MAX = 500;

/** 입력 코드를 서버 형식(대문자)으로 맞춘다. 앞뒤 공백은 뺀다 */
export function normalizeCode(text: string): string {
  return text.trim().toUpperCase();
}

/** 이름 검증. 오류 문구 또는 null */
export function nameError(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return '이름을 입력해주세요.';
  if (trimmed.length > NAME_MAX) {
    return `이름은 ${NAME_MAX}자 이내로 입력해주세요.`;
  }
  return null;
}

/** 코드 검증(추가할 때만). 오류 문구 또는 null */
export function codeError(
  code: string,
  takenCodes: readonly string[],
): string | null {
  if (!code) return '코드를 입력해주세요.';
  if (!CODE_PATTERN.test(code)) return `코드는 ${CODE_HINT}로 입력해주세요.`;
  if (takenCodes.includes(code)) return '이미 있는 코드예요.';
  return null;
}

/** 변경 사유 검증(선택 입력). 오류 문구 또는 null */
export function noteError(note: string): string | null {
  return note.trim().length > NOTE_MAX
    ? `변경 사유는 ${NOTE_MAX}자 이내로 입력해주세요.`
    : null;
}
