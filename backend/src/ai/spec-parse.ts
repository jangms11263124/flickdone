/**
 * 사양서 글 → 제작 조건 (2차 QA 39, 방향 C). LLM 없이 라벨·별칭 규칙으로만 읽는 순수 함수다.
 * DB·네트워크·파일에 의존하지 않는다. 글 뽑기는 spec-text.ts, 품목에 넣기는 QuoteIntakeService가 한다.
 *
 * 읽는 칸은 제작 조건뿐이다: 재질 · 고정밀(0.05mm) · 수량 · 후처리 · 희망 수령일. 크기는 읽지 않는다(2차 QA 41).
 * 맞추지 못하거나 여러 값과 맞는 칸은 추측하지 않고 unmatched로 남긴다.
 */
import { z } from 'zod';
import { aliases } from './intake-assets';
import type { Options } from './intake.types';

export const SPEC_PARSE_VERSION = 'spec-parse-v1';

export type SpecField =
  | 'materialCode'
  | 'quantity'
  | 'layerHeightMm'
  | 'finishCodes'
  | 'requestedDueDate';

/** 읽은 값 하나와 사양서의 원문 */
type Read<T> = { value: T; raw: string };

export type SpecRow = {
  /** 이 값이 어느 파일의 것인지. 사양서에 파일 이름이 없으면 null(모든 품목) */
  fileName: string | null;
  materialCode?: Read<string> | undefined;
  quantity?: Read<number> | undefined;
  /** 고정밀 예 = 0.05, 아니요 = null(기계 기본) */
  layerHeightMm?: Read<number | null> | undefined;
  finishCodes?: Read<string[]> | undefined;
};

export type SpecUnmatched = {
  /** row: 파일 이름은 보이는데 읽지 못한 표 행 */
  field: SpecField | 'row';
  raw: string;
  reason: 'UNKNOWN' | 'AMBIGUOUS' | 'OUT_OF_RANGE';
};

export type SpecParseStatus = 'PARSED' | 'EMPTY' | 'UNREADABLE';

export type SpecParseResult = {
  parserVersion: string;
  /** PARSED: 넣을 값을 하나 이상 읽음 · EMPTY: 글은 있으나 넣을 값 없음 · UNREADABLE: 글을 얻지 못함 */
  status: SpecParseStatus;
  source: { format: string; method: 'PDF_TEXT' | 'NONE'; pages: number };
  requestedDueDate?: Read<string> | undefined;
  rows: SpecRow[];
  unmatched: SpecUnmatched[];
  errorCode: string | null;
};

const readSchema = <T extends z.ZodType>(value: T) =>
  z.object({ value, raw: z.string() });
/** 저장한 파싱 결과(ai_call_logs.result)를 다시 읽는다. 모양이 맞지 않으면 null */
export const specParseResultSchema = z.object({
  parserVersion: z.string(),
  status: z.enum(['PARSED', 'EMPTY', 'UNREADABLE']),
  source: z.object({
    format: z.string(),
    method: z.enum(['PDF_TEXT', 'NONE']),
    pages: z.number().int().min(0),
  }),
  requestedDueDate: readSchema(z.iso.date()).optional(),
  rows: z.array(
    z.object({
      fileName: z.string().nullable(),
      materialCode: readSchema(z.string()).optional(),
      quantity: readSchema(z.number().int()).optional(),
      layerHeightMm: readSchema(z.number().nullable()).optional(),
      finishCodes: readSchema(z.array(z.string())).optional(),
    }),
  ),
  unmatched: z.array(
    z.object({
      field: z.enum([
        'materialCode',
        'quantity',
        'layerHeightMm',
        'finishCodes',
        'requestedDueDate',
        'row',
      ]),
      raw: z.string(),
      reason: z.enum(['UNKNOWN', 'AMBIGUOUS', 'OUT_OF_RANGE']),
    }),
  ),
  errorCode: z.string().nullable(),
}) satisfies z.ZodType<SpecParseResult>;

export type SpecParsePolicy = {
  materials: { code: string; name: string }[];
  finishes: { code: string; name: string }[];
};

type Label = 'file' | SpecField;

// 줄 맨 앞의 라벨. 긴 것부터 맞춘다(예: '희망 수령일'을 '수령일'보다 먼저)
const LABELS: { label: Label; words: string[] }[] = [
  {
    label: 'file',
    words: [
      '파일명',
      '파일 이름',
      '파일',
      '모델명',
      '모델 파일',
      'file name',
      'filename',
      'file',
    ],
  },
  { label: 'materialCode', words: ['재질', '소재', '레진', 'material'] },
  { label: 'quantity', words: ['수량', '개수', 'quantity', 'qty'] },
  {
    label: 'layerHeightMm',
    words: [
      '고정밀 출력',
      '고정밀',
      '정밀도',
      '적층 높이',
      '적층 두께',
      '적층',
      'layer height',
      'precision',
    ],
  },
  {
    label: 'finishCodes',
    words: ['후처리', '후가공', '후공정', '마감', 'finishing', 'finish'],
  },
  {
    label: 'requestedDueDate',
    words: [
      '희망 수령일',
      '희망 납기일',
      '희망 납기',
      '희망 수령',
      '납기일',
      '납기',
      '수령일',
      '납품일',
      'due date',
      'due',
    ],
  },
];

const compact = (text: string) =>
  text.normalize('NFC').replace(/\s+/g, '').toLowerCase();

/** 라벨 낱말을 공백 차이와 상관없이 맞추는 정규식 조각 */
const labelPattern = (word: string) =>
  word
    .split(/\s+/)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`))
    .join(String.raw`\s*`);

const LABEL_WORDS = LABELS.flatMap(({ label, words }) =>
  words.map((word) => ({ label, word })),
).sort((a, b) => compact(b.word).length - compact(a.word).length);

// 줄 맨 앞(번호·글머리표 뒤)에 라벨, 그 뒤 콜론 또는 공백, 그리고 값
const LINE_LABEL = new RegExp(
  String.raw`^\s*(?:[-•·*▪■□○●]|\d+[.)])?\s*(` +
    LABEL_WORDS.map(({ word }) => labelPattern(word)).join('|') +
    String.raw`)\s*(?:\([^)]*\))?\s*(?:([:：=])\s*|\s{1,}|$)(.*)$`,
  'i',
);

function labelOf(word: string): Label | undefined {
  const key = compact(word);
  return LABEL_WORDS.find((entry) => compact(entry.word) === key)?.label;
}

// 파일 이름 칸을 가르는 문자. 줄을 이 문자로 먼저 자르고, 낱말마다 시작에 고정한 정규식을 적용한다.
// 줄 전체를 전역 정규식으로 훑으면 점이 이어진 긴 줄('a.a.a…')에서 시작 위치마다 줄 끝까지 되돌아가
// 줄 길이의 제곱만큼 걸린다(이벤트 루프가 멈춘다). 낱말 하나에는 시작 위치가 하나뿐이라 낱말 길이에 비례한다
const FILE_NAME_SEPARATOR = /[\s|,;:"'[\]]+/;
const FILE_NAME = /^[^\s|,;:"'[\]]+\.(?:stl|obj)\b/i;

/** 글에 나온 STL·OBJ 파일 이름을 나온 순서대로. 구분 문자 사이 낱말 하나에 하나까지다 */
export function specFileNames(text: string): string[] {
  const names: string[] = [];
  for (const token of text.split(FILE_NAME_SEPARATOR)) {
    const name = FILE_NAME.exec(token)?.[0];
    if (name) names.push(name);
  }
  return names;
}

// 이보다 긴 줄은 사양서의 라벨 줄이나 표 행이 아니다. 빈 줄처럼 건너뛰어 줄마다 쓰는 정규식의 시간을 묶어 둔다
export const MAX_SPEC_LINE_LENGTH = 2000;

type Alias = { code: string; kind: 'material' | 'finish'; word: string };

/** 정책 이름·코드와 별칭 사전(assets/aliases.json)을 한 목록으로. 긴 것부터 맞춘다 */
function aliasList(policy: SpecParsePolicy): Alias[] {
  const list: Alias[] = [];
  const add = (kind: Alias['kind'], code: string, words: string[]) => {
    for (const word of words)
      if (compact(word)) list.push({ code, kind, word });
  };
  for (const material of policy.materials)
    add('material', material.code, [
      material.code,
      material.name,
      // '터프(Tough)'처럼 괄호 안에 다른 이름을 둔 경우
      ...parenContents(material.name),
      withoutParenGroups(material.name),
      ...(aliases.materials[material.code] ?? []),
    ]);
  for (const finish of policy.finishes)
    add('finish', finish.code, [
      finish.code,
      finish.name,
      withoutParenGroups(finish.name),
      ...(aliases.finishes[finish.code] ?? []),
    ]);
  return list.sort((a, b) => compact(b.word).length - compact(a.word).length);
}

// 한글 별칭 바로 앞에 오면 뜻을 뒤집는 글자
const NEGATING_PREFIX = new Set(['불', '비', '반', '무']);
// 별칭과 함께 있으면 '그것을 하지 않음'일 수 있는 말. 이런 값은 추측하지 않는다('도색 없음' → 도색 아님)
const NEGATION = /없|않|제외|빼|불필요|미적용|미사용|금지|말고|대신/;

/**
 * 글에서 별칭을 긴 것부터 찾아 지운다(겹쳐 두 번 세지 않게). '투명 코팅'(후처리)을 '투명'(재질)보다 먼저 맞춘다.
 * 영문은 낱말 경계에서만 맞춘다('clear'가 'nuclear'에 걸리지 않게)
 */
function takeAliases(text: string, list: Alias[], kinds: Alias['kind'][]) {
  let rest = compact(text);
  const found: Alias[] = [];
  for (const alias of list) {
    if (!kinds.includes(alias.kind)) continue;
    const needle = compact(alias.word);
    const index = rest.indexOf(needle);
    if (index < 0) continue;
    const before = rest[index - 1];
    if (/^[a-z0-9_]+$/.test(needle)) {
      const after = rest[index + needle.length];
      if ((before && /[a-z]/.test(before)) || (after && /[a-z]/.test(after)))
        continue;
    } else if (before && NEGATING_PREFIX.has(before)) {
      // '불투명'·'비투명'은 '투명'이 아니다
      continue;
    }
    found.push(alias);
    rest = rest.slice(0, index) + '\u0000' + rest.slice(index + needle.length);
  }
  return { found, rest };
}

const NONE_WORDS = new Set([
  '없음',
  '없이',
  '해당없음',
  '불필요',
  '미적용',
  'none',
  'n/a',
  '-',
  'x',
]);
const YES_WORDS = new Set([
  '예',
  '네',
  'yes',
  'y',
  'o',
  '○',
  '사용',
  '필요',
  '적용',
  '있음',
  '고정밀',
]);
const NO_WORDS = new Set([
  '아니요',
  '아니오',
  'no',
  'n',
  'x',
  '×',
  '미사용',
  '불필요',
  '미적용',
  '없음',
  '일반',
]);

// assets/aliases.json의 finish_none_expressions와 같은 말(별칭 읽기는 재질·후처리만 들여온다)
const FINISH_NONE_EXPRESSIONS = [
  '후처리 없이',
  '추가 후처리 없음',
  '후가공 필요 없음',
  '추가 작업 없이',
  '기본 후처리만',
];

const isNone = (value: string) =>
  NONE_WORDS.has(compact(value)) ||
  FINISH_NONE_EXPRESSIONS.some((word) =>
    compact(value).includes(compact(word)),
  );

function readMaterial(raw: string, list: Alias[]) {
  const codes = [
    ...new Set(takeAliases(raw, list, ['material']).found.map((a) => a.code)),
  ];
  if (codes.length === 1 && !NEGATION.test(raw)) return { value: codes[0]! };
  return {
    reason: codes.length ? ('AMBIGUOUS' as const) : ('UNKNOWN' as const),
  };
}

function readFinishes(raw: string, list: Alias[]) {
  if (isNone(raw)) return { value: [] as string[] };
  const codes = [
    ...new Set(takeAliases(raw, list, ['finish']).found.map((a) => a.code)),
  ];
  if (!codes.length) return { reason: 'UNKNOWN' as const };
  // '도색 없음'·'연마 제외'처럼 이름과 부정이 함께 있으면 하라는 말인지 모른다
  return NEGATION.test(raw)
    ? { reason: 'AMBIGUOUS' as const }
    : { value: codes };
}

/**
 * 값이 수로 시작할 때만 수량으로 본다('5개', '12', '2 EA', '3pcs', '1,000개 (예비 포함)').
 * 단위는 낱개를 뜻하는 개·ea·pcs만 읽는다. '3세트'·'2 set'·'1대'는 한 벌에 몇 개인지 몰라 읽지 않는다.
 * '±10% 허용'·'총 5개'·'50mm'처럼 수가 다른 뜻이거나 앞에 다른 말이 있어도 읽지 않는다
 */
function readQuantity(raw: string) {
  const match =
    // 단위 앞뒤 공백을 한 \s*씩만 둔다. '\s*(단위)?\s*'처럼 이어 쓰면 공백이 길 때 제곱 시간이 걸린다
    /^\s*(\d{1,3}(?:,\d{3})+|\d+)\s*(?:(?:개|ea|pcs)\s*)?(?:$|[(/,])/i.exec(
      raw,
    );
  if (!match) return { reason: 'UNKNOWN' as const };
  const value = Number(match[1]!.replaceAll(',', ''));
  return Number.isInteger(value) && value >= 1 && value <= 10000
    ? { value }
    : { reason: 'OUT_OF_RANGE' as const };
}

/**
 * 괄호 묶음('(…)')을 지운 글. text.replace(/\([^)]*\)/g, '')와 같은 결과를 한 번 훑어 만든다.
 * 그 정규식은 닫는 괄호 없이 '('가 이어진 긴 낱말에서 '('마다 끝까지 읽어 길이의 제곱이 걸린다.
 * 닫는 괄호가 없는 '('를 만나면 그 뒤에도 짝이 없으므로 나머지는 그대로 둔다
 */
export function withoutParenGroups(text: string): string {
  let out = '';
  let at = 0;
  for (
    let open = text.indexOf('(', at);
    open >= 0;
    open = text.indexOf('(', at)
  ) {
    const close = text.indexOf(')', open + 1);
    if (close < 0) break;
    out += text.slice(at, open);
    at = close + 1;
  }
  return out + text.slice(at);
}

/**
 * 괄호 묶음 안의 글(빈 묶음은 뺀다). [...text.matchAll(/\(([^)]+)\)/g)].map((m) => m[1])과
 * 같은 결과를 한 번 훑어 만든다. withoutParenGroups와 같은 이유로 정규식을 쓰지 않는다
 */
export function parenContents(text: string): string[] {
  const out: string[] = [];
  for (let open = text.indexOf('('); open >= 0;) {
    const close = text.indexOf(')', open + 1);
    if (close < 0) break;
    // '()'는 정규식처럼 건너뛰고 그다음 '('부터 다시 찾는다
    if (close > open + 1) out.push(text.slice(open + 1, close));
    open = text.indexOf('(', close > open + 1 ? close + 1 : open + 1);
  }
  return out;
}

/**
 * 고정밀(0.05mm 적층) 예·아니요. '고정밀 (0.05mm)'·'0.05mm'·'예'·'아니요'를 읽는다.
 * '±0.1mm'처럼 공차로 보이는 값은 적층 두께가 아니라 읽지 않는다
 */
function readPrecision(raw: string) {
  const text = compact(raw);
  if (/±|공차|오차|tolerance/.test(text)) return { reason: 'UNKNOWN' as const };
  const plain = withoutParenGroups(text);
  const layer = /^(?:적층)?(0\.05|0\.10?)(?:mm)?(?:적층)?$/.exec(plain);
  if (layer) return { value: layer[1] === '0.05' ? 0.05 : null };
  // '고정밀 (0.05mm)'처럼 괄호 안에 두께를 적은 경우
  if (/^고정밀\(0\.05(?:mm)?\)$/.test(text)) return { value: 0.05 };
  const word = plain.replaceAll('.', '');
  // '고정밀 출력: 예'처럼 값이 '예'·'아니요'인 경우가 대부분이다. 아니요를 먼저 본다('아니요'에 '예'가 없도록)
  if (NO_WORDS.has(word)) return { value: null };
  if (YES_WORDS.has(word)) return { value: 0.05 };
  return { reason: 'UNKNOWN' as const };
}

/** 날짜를 YYYY-MM-DD로. 연도가 없으면 올해, 이미 지난 날이면 다음 해로 본다 */
function readDate(raw: string, today: string) {
  const text = raw.normalize('NFC');
  const pad = (n: number) => String(n).padStart(2, '0');
  const make = (y: number, m: number, d: number) => {
    const date = new Date(Date.UTC(y, m - 1, d));
    if (
      date.getUTCFullYear() !== y ||
      date.getUTCMonth() !== m - 1 ||
      date.getUTCDate() !== d
    )
      return null;
    return `${y}-${pad(m)}-${pad(d)}`;
  };
  // 값이 날짜로 시작할 때만 읽는다('지연 시 3.5일' 같은 글은 날짜가 아니다)
  const full =
    /^[\s~]*(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})/.exec(text);
  if (full) {
    const value = make(Number(full[1]), Number(full[2]), Number(full[3]));
    return value ? { value } : { reason: 'UNKNOWN' as const };
  }
  // 연도 없는 날: '11/27', '11월 27일'. 점('11.27')은 그 값만 있을 때만(소수와 헷갈리지 않게)
  const short =
    /^[\s~]*(\d{1,2})\s*[/월]\s*(\d{1,2})(?!\d)/.exec(text) ??
    // 꼬리 공백은 '일'·'까지' 뒤에 붙여 맞춘다. '\s*(?:일)?\s*(?:까지)?\s*$'처럼 공백 자리를 셋 두면
    // 공백이 긴 글('1.1' + 공백 + 'x')에서 공백을 나눠 갖는 경우를 모두 되돌아 보느라 길이의 세제곱이 걸린다
    /^[\s~]*(\d{1,2})\.(\d{1,2})\s*(?:일\s*)?(?:까지\s*)?$/.exec(text);
  if (short) {
    const year = Number(today.slice(0, 4));
    let value = make(year, Number(short[1]), Number(short[2]));
    if (value && value < today)
      value = make(year + 1, Number(short[1]), Number(short[2]));
    return value ? { value } : { reason: 'UNKNOWN' as const };
  }
  return { reason: 'UNKNOWN' as const };
}

// 표 칸의 수량: '12', '1,000', '5개', '2EA'
const QUANTITY_TOKEN = /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:개|ea|pcs)?$/i;

type Reader = (raw: string) => {
  value?: unknown;
  reason?: SpecUnmatched['reason'];
};

/**
 * 표 한 행(머리글 뒤 줄): 파일 이름을 떼고, 재질·후처리 별칭을 긴 것부터 지운 뒤
 * 남은 정수는 수량, 예·아니요·0.05는 고정밀으로 본다. 칸 경계가 공백 하나여도 읽힌다
 */
function readTableRow(
  line: string,
  headers: Label[],
  list: Alias[],
  today: string,
): {
  row: SpecRow;
  due?: string | undefined;
  unmatched: SpecUnmatched[];
} | null {
  const files = specFileNames(line);
  if (headers.includes('file') && files.length !== 1) return null;
  let text = line;
  for (const file of files) text = text.replace(file, ' ');
  const row: SpecRow = { fileName: files[0] ?? null };
  const unmatched: SpecUnmatched[] = [];
  const raw = line.trim();
  let due: string | undefined;
  if (headers.includes('requestedDueDate'))
    ({ text, due } = takeRowDate(text, today));
  const { found, rest } = takeAliases(text, list, ['material', 'finish']);
  if (headers.includes('materialCode'))
    readRowMaterial(row, unmatched, aliasCodes(found, 'material'), raw);
  // 맞춘 별칭을 원문 줄에서도 지운 나머지 낱말. 'Tough 2000'의 2000을 수량으로 읽지 않게 한다
  let cleaned = text;
  for (const alias of found)
    cleaned = cleaned.replace(new RegExp(labelPattern(alias.word), 'i'), ' ');
  const tokens = cleaned
    .split(/[\s|,]+/)
    .map((token) => token.trim())
    .filter(Boolean);
  if (headers.includes('finishCodes'))
    readRowFinishes(row, unmatched, aliasCodes(found, 'finish'), raw, {
      cleaned,
      tokens,
      rest,
    });
  if (headers.includes('layerHeightMm')) readRowPrecision(row, tokens, raw);
  if (headers.includes('quantity'))
    readRowQuantity(row, unmatched, tokens, raw);
  return { row, due, unmatched };
}

// 표 칸의 날짜: 연도가 있는 날('2026-11-27', '2026년 11월 27일')과 연도 없는 날('11/27', '11.27', '11월 27일')
const ROW_FULL_DATE = /\d{4}\s*[-./년]\s*\d{1,2}\s*[-./월]\s*\d{1,2}\s*일?/;
const ROW_SHORT_DATE = /\d{1,2}\s*[./월]\s*\d{1,2}\s*일?/;

/** 줄에서 처음 나오는 날짜. 같은 자리에서 둘 다 맞으면 연도가 있는 날(한 정규식의 'A|B'와 같은 결과) */
function firstRowDate(text: string): string | undefined {
  const full = ROW_FULL_DATE.exec(text);
  const short = ROW_SHORT_DATE.exec(text);
  if (!full) return short?.[0];
  if (!short) return full[0];
  return short.index < full.index ? short[0] : full[0];
}

/** 표 행의 날짜를 읽고 줄에서 지운다 */
function takeRowDate(
  text: string,
  today: string,
): { text: string; due: string | undefined } {
  const date = firstRowDate(text);
  if (!date) return { text, due: undefined };
  const read = readDate(date, today);
  return { text: text.replace(date, ' '), due: read.value };
}

/** 맞춘 별칭의 정책 코드(중복 없이, 맞춘 순서) */
function aliasCodes(found: Alias[], kind: Alias['kind']): string[] {
  return [...new Set(found.filter((a) => a.kind === kind).map((a) => a.code))];
}

function readRowMaterial(
  row: SpecRow,
  unmatched: SpecUnmatched[],
  materials: string[],
  raw: string,
) {
  if (materials.length === 1) row.materialCode = { value: materials[0]!, raw };
  else
    unmatched.push({
      field: 'materialCode',
      raw,
      reason: materials.length ? 'AMBIGUOUS' : 'UNKNOWN',
    });
}

function readRowFinishes(
  row: SpecRow,
  unmatched: SpecUnmatched[],
  finishes: string[],
  raw: string,
  words: { cleaned: string; tokens: string[]; rest: string },
) {
  if (finishes.length && NEGATION.test(words.cleaned))
    unmatched.push({ field: 'finishCodes', raw, reason: 'AMBIGUOUS' });
  else if (finishes.length) row.finishCodes = { value: finishes, raw };
  else if (
    words.tokens.some((token) => isNone(token)) ||
    words.rest.includes('없음')
  )
    row.finishCodes = { value: [], raw };
}

function readRowPrecision(row: SpecRow, tokens: string[], raw: string) {
  // '없음'·'-'는 후처리 칸의 값일 수 있어 고정밀 값으로 보지 않는다
  const precision = tokens
    .filter((token) => !['없음', '-'].includes(token))
    .map((token) => readPrecision(token))
    .find((read) => 'value' in read);
  if (precision && 'value' in precision)
    row.layerHeightMm = { value: precision.value, raw };
}

function readRowQuantity(
  row: SpecRow,
  unmatched: SpecUnmatched[],
  tokens: string[],
  raw: string,
) {
  const numbers = tokens.filter((token) => QUANTITY_TOKEN.test(token));
  const read =
    numbers.length === 1
      ? readQuantity(numbers[0]!)
      : {
          reason: numbers.length
            ? ('AMBIGUOUS' as const)
            : ('UNKNOWN' as const),
        };
  if ('value' in read) row.quantity = { value: read.value, raw };
  else unmatched.push({ field: 'quantity', raw, reason: read.reason });
}

const hasValue = (row: SpecRow) =>
  row.materialCode !== undefined ||
  row.quantity !== undefined ||
  row.layerHeightMm !== undefined ||
  row.finishCodes !== undefined;

/**
 * 쪽별 글(pdftotext -layout)을 읽는다.
 * - '라벨: 값' 줄(콜론이 없어도 라벨 뒤 공백이면 값): 파일 라벨이 다시 나오면 새 묶음을 시작한다.
 * - 머리글 줄(라벨이 둘 이상이고 그중 하나가 파일·재질·수량)의 다음 줄들은 표 행으로 읽는다.
 */
export function parseSpecText(
  pages: string[],
  policy: SpecParsePolicy,
  today: string,
): Omit<SpecParseResult, 'source' | 'errorCode'> {
  const reader = new SpecTextReader(aliasList(policy), today);
  for (const page of pages) reader.readPage(page);
  reader.flush();
  const { rows, unmatched } = reader;
  // 희망 수령일은 견적에 하나다. 여럿이면 가장 이른 날(가장 보수적인 날)
  const due = reader.dues.toSorted((a, b) => a.value.localeCompare(b.value))[0];
  return {
    parserVersion: SPEC_PARSE_VERSION,
    status: rows.length || due ? 'PARSED' : 'EMPTY',
    ...(due ? { requestedDueDate: due } : {}),
    rows,
    unmatched,
  };
}

/** parseSpecText가 쪽·줄을 차례로 읽으며 쌓는 값. 줄 하나를 읽는 규칙은 아래 메서드에 나눠 둔다 */
class SpecTextReader {
  readonly rows: SpecRow[] = [];
  readonly unmatched: SpecUnmatched[] = [];
  readonly dues: Read<string>[] = [];
  private current: SpecRow = { fileName: null };
  private readonly readers: Record<SpecField, Reader>;

  constructor(
    private readonly list: Alias[],
    private readonly today: string,
  ) {
    this.readers = {
      materialCode: (raw) => readMaterial(raw, list),
      quantity: readQuantity,
      layerHeightMm: readPrecision,
      finishCodes: (raw) => readFinishes(raw, list),
      requestedDueDate: (raw) => readDate(raw, today),
    };
  }

  flush() {
    if (hasValue(this.current)) this.rows.push(this.current);
    this.current = { fileName: null };
  }

  readPage(page: string) {
    let headers: Label[] | null = null;
    // 정규식의 '.'이 넘지 못하는 줄 끝 글자(짝 없는 \r, U+2028·U+2029)에서도 줄을 나눈다. 줄 안에 남으면
    // 라벨 정규식의 '(.*)$'가 실패해, 라벨 뒤 공백을 '\s*'들이 나눠 갖는 경우를 모두 되돌아 보느라 매우 오래 걸린다
    for (const line of page.split(/\r\n|[\n\r\u2028\u2029]/)) {
      if (!line.trim() || line.length > MAX_SPEC_LINE_LENGTH) continue;
      headers = this.readLine(line, headers);
    }
  }

  /** 한 줄을 읽고, 다음 줄을 표 행으로 읽을 머리글(없으면 null)을 돌려준다 */
  private readLine(line: string, headers: Label[] | null): Label[] | null {
    const header = tableHeader(line);
    if (header) {
      this.flush();
      return header;
    }
    if (headers && this.readTableLine(line, headers)) return headers;
    this.readLabelLine(line);
    return null;
  }

  /** 표 행으로 읽었으면 true. 읽지 못했으면 표가 끝난 것으로 본다 */
  private readTableLine(line: string, headers: Label[]): boolean {
    const read = readTableRow(line, headers, this.list, this.today);
    if (read && (hasValue(read.row) || read.due)) {
      if (hasValue(read.row)) this.rows.push(read.row);
      if (read.due) this.dues.push({ value: read.due, raw: line.trim() });
      this.unmatched.push(...read.unmatched);
      return true;
    }
    // 파일 이름이 보이는데 읽지 못한 행은 그 행만 건너뛰고 뒤 행은 계속 읽는다(못 읽은 것으로 남긴다)
    if (/\.(?:stl|obj)\b/i.test(line)) {
      this.unmatched.push({
        field: 'row',
        raw: line.trim(),
        reason: 'UNKNOWN',
      });
      return true;
    }
    return false;
  }

  /** '라벨: 값' 줄 */
  private readLabelLine(line: string) {
    // 앞 공백을 먼저 뗀다. 정규식의 '^\s*'와 같은 결과지만, 공백이 긴 줄에서 '^\s*'와 뒤의 '\s*'가 공백을
    // 나눠 갖는 경우를 모두 되돌아 보느라 줄 길이의 제곱만큼 걸리는 것을 막는다
    const match = LINE_LABEL.exec(line.trimStart());
    if (!match) return;
    const label = labelOf(match[1]!);
    const raw = match[3]!.trim();
    if (!label || !raw) return;
    // 콜론 없이 라벨 뒤에 바로 값이 오는 줄('재질   투명')은 표 칸처럼 짧을 때만 값으로 본다.
    // '수량 증감은 ±10% 허용합니다'처럼 라벨 낱말로 시작하는 문장은 읽지 않는다
    if (!match[2] && (raw.length > 20 || /[다요]\.?$/.test(raw))) return;
    if (label === 'file') this.startFile(raw);
    else this.readField(label, raw);
  }

  /** 파일 라벨이 다시 나오면 새 묶음을 시작한다 */
  private startFile(raw: string) {
    const file = specFileNames(raw)[0];
    if (!file) return;
    if (this.current.fileName !== null || hasValue(this.current)) this.flush();
    this.current.fileName = file;
  }

  private readField(label: SpecField, raw: string) {
    const read = this.readers[label](raw);
    if (read.value === undefined) {
      this.unmatched.push({
        field: label,
        raw,
        reason: read.reason ?? 'UNKNOWN',
      });
      return;
    }
    if (label === 'requestedDueDate') {
      this.dues.push({ value: read.value as string, raw });
      return;
    }
    // 같은 묶음에 같은 칸이 또 나오면 새 묶음으로 본다(파일 이름 없이 반복된 표기)
    if (this.current[label] !== undefined) this.flush();
    (this.current as Record<string, unknown>)[label] = {
      value: read.value,
      raw,
    };
  }
}

// 표 머리글에 함께 올 수 있지만 읽지 않는 칸 이름
const OTHER_HEADERS = [
  'no',
  '번호',
  '순번',
  '항목',
  '품명',
  '품목',
  '비고',
  '규격',
  '크기',
  '치수',
  '단가',
  '금액',
  '구분',
  '값',
];

/**
 * 라벨 낱말(둘 이상)과 읽지 않는 칸 이름만으로 된 줄이면 표 머리글. 칸 사이가 공백 하나여도 된다.
 * '재질과 수량을 확인'처럼 다른 말이 섞인 글은 머리글이 아니다. 칸 순서대로 돌려준다
 */
function tableHeader(line: string): Label[] | null {
  if (/[:：]/.test(line)) return null;
  let rest = compact(line).replaceAll('|', '');
  const found: { label: Label; index: number }[] = [];
  for (const { label, word } of LABEL_WORDS) {
    const needle = compact(word);
    let index = rest.indexOf(needle);
    while (index >= 0) {
      found.push({ label, index });
      rest =
        rest.slice(0, index) +
        '\u0000'.repeat(needle.length) +
        rest.slice(index + needle.length);
      index = rest.indexOf(needle);
    }
  }
  let leftover = rest.replaceAll('\u0000', ' ');
  for (const word of OTHER_HEADERS) leftover = leftover.replaceAll(word, ' ');
  if (leftover.trim()) return null;
  const labels = found
    .toSorted((a, b) => a.index - b.index)
    .map((f) => f.label);
  if (new Set(labels).size < 2) return null;
  if (
    !labels.some(
      (l) => l === 'file' || l === 'materialCode' || l === 'quantity',
    )
  )
    return null;
  return labels;
}

/** 품목에 넣을 때 쓰는 파일 이름 비교 키: 소문자, 확장자·공백·점·밑줄·하이픈 빼기 (OCR이 'cover.stl'을 'coverstl'로 읽는 경우 대비) */
export const fileKey = (name: string) =>
  name
    .normalize('NFC')
    .toLowerCase()
    .replace(/\.(stl|obj)$/i, '')
    .replace(/(stl|obj)$/i, '')
    .replace(/[\s._-]+/g, '');

const FIELD_ORDER: SpecField[] = [
  'materialCode',
  'layerHeightMm',
  'quantity',
  'finishCodes',
  'requestedDueDate',
];

/**
 * 사양서 행을 견적 품목에 짝짓는다 (2차 QA 39 결정: 파일 이름별). 돌려주는 Map에 없는 품목은 건드리지 않는다.
 * - 파일 이름이 있는 행: 비교 키(fileKey)가 같은 품목 하나에만. 같은 키의 품목·행이 둘 이상이면 넣지 않는다.
 *   파일 이름 없는 행이 하나 있으면 그 행의 값으로 빈 칸을 채운다(공통 재질 + 파일별 수량 같은 사양서).
 * - 사양서에 파일 이름이 하나도 없고 행이 하나면 모든 품목에 넣는다(행이 여럿이면 어느 품목인지 몰라 넣지 않는다).
 */
export function matchSpecRows(
  rows: SpecRow[],
  items: { itemNo: number; fileName: string }[],
): Map<number, SpecRow> {
  const fileRows = rows.filter((row) => row.fileName !== null);
  const common = rows.filter((row) => row.fileName === null);
  const shared = common.length === 1 ? common[0] : undefined;
  const matched = new Map<number, SpecRow>();
  for (const item of items) {
    const key = fileKey(item.fileName);
    if (!fileRows.length) {
      if (shared) matched.set(item.itemNo, shared);
      continue;
    }
    if (items.filter((other) => fileKey(other.fileName) === key).length > 1)
      continue;
    const found = fileRows.filter((row) => fileKey(row.fileName!) === key);
    if (found.length !== 1) continue;
    matched.set(item.itemNo, { ...shared, ...found[0]! });
  }
  return matched;
}

/**
 * 사양서 값으로 덮어쓴 품목 옵션 (2차 QA 39 결정: 사양서로 덮어쓰고 그 뒤 고객이 바꾼다).
 * 읽지 못한 칸은 지금 값을 둔다. 재질이 바뀌면 새 재질에서 안 되는 후처리·고정밀은 뺀다(FE 재질 카드와 같은 규칙)
 */
export function specOptions(
  row: SpecRow,
  current: Options,
  materials: {
    code: string;
    layerHeightsMm: number[];
    allowedFinishCodes: string[];
  }[],
): Options {
  const materialCode = row.materialCode?.value ?? current.materialCode;
  const material = materials.find((m) => m.code === materialCode);
  const finishCodes = (row.finishCodes?.value ?? current.finishCodes).filter(
    (code) => !material || material.allowedFinishCodes.includes(code),
  );
  const layer =
    row.layerHeightMm === undefined
      ? current.layerHeightMm
      : row.layerHeightMm.value;
  return {
    materialCode,
    quantity: row.quantity?.value ?? current.quantity,
    finishCodes,
    layerHeightMm:
      layer !== null && material?.layerHeightsMm.includes(layer) ? layer : null,
  };
}

/**
 * 견적 응답 specFile.parsed: 마지막 파싱의 상태, 읽은 칸, 다 맞춰 넣었는지(complete, 지금 품목 기준).
 * complete는 고객 알림 말을 고르는 데만 쓴다(사양서는 운영자 확인 사유가 아니다). 파싱 기록이 없으면 null
 */
export function specParseSummary(
  result: unknown,
  items: readonly { fileName: string }[],
): { status: SpecParseStatus; fields: SpecField[]; complete: boolean } | null {
  const parsed = specParseResultSchema.safeParse(result).data;
  if (!parsed) return null;
  const fields = new Set<SpecField>();
  for (const row of parsed.rows)
    for (const field of FIELD_ORDER)
      if (field !== 'requestedDueDate' && row[field] !== undefined)
        fields.add(field);
  if (parsed.requestedDueDate) fields.add('requestedDueDate');
  return {
    status: parsed.status,
    fields: FIELD_ORDER.filter((field) => fields.has(field)),
    complete: specCovered(parsed, items),
  };
}

/**
 * 사양서를 다 맞춰 넣었는지. 아래를 모두 만족할 때만 참이고, 아니면 고객에게 나머지를 직접 고르라고 알린다.
 * - 값을 하나 이상 읽었다(PARSED)
 * - 읽었지만 못 맞춘 칸이 없다(unmatched 없음: 모르는 재질, 부정이 섞인 후처리, 못 읽은 표 행 등)
 * - 파일 이름이 있는 행마다 같은 이름의 품목이 정확히 하나 있다
 * - 파일 이름 없는 행은 하나 이하다(여럿이면 어느 품목 것인지 모른다)
 */
export function specCovered(
  result: SpecParseResult,
  items: readonly { fileName: string }[],
): boolean {
  if (result.status !== 'PARSED' || result.unmatched.length) return false;
  if (result.rows.filter((row) => row.fileName === null).length > 1)
    return false;
  return result.rows.every(
    (row) =>
      row.fileName === null ||
      items.filter((item) => fileKey(item.fileName) === fileKey(row.fileName!))
        .length === 1,
  );
}
