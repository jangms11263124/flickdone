import { ApiError } from '../common/api-error';
import { orderStatus, paymentStatus, quoteStatus } from '../db/schema';

/** 자연어 통계 조회(S15P31D110-197)의 SQL 규칙. DB를 읽지 않는 순수 함수 */
export const STATS_ASK_PROMPT_VERSION = 'stats-ask-r1';
export const STATS_ROW_LIMIT = 200;
export const STATS_READER_ROLE = 'orinu_stats_reader';

const rejected = (reason: string) =>
  new ApiError(422, 'STATS_QUERY_REJECTED', '실행할 수 없는 조회입니다', {
    reason,
  });

/**
 * 문자열·따옴표 이름 밖의 괄호가 0 아래로 내려가지 않고 0으로 끝나야 감싼 괄호를 닫고 `UNION` 등으로
 * 빠져나가 행 크기 검사를 피할 수 없다. `\`로 따옴표를 숨기는 E'…'와 $ 따옴표는 받지 않는다
 */
function assertWrappable(text: string) {
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i);
    if (quote) {
      if (c === quote) quote = null; // ''·"" 이스케이프는 닫고 바로 다시 연 것과 같다
      continue;
    }
    depth = depthAfter(text, i, depth);
    if (depth < 0) throw rejected('UNBALANCED');
    if (c === "'" || c === '"') quote = c;
  }
  if (quote !== null || depth !== 0) throw rejected('UNBALANCED');
}
/** 따옴표 밖 글자 하나를 지난 뒤의 괄호 깊이. E'…'(앞이 낱말이 아닌 e)·$·\는 받지 않는다 */
function depthAfter(text: string, i: number, depth: number) {
  const c = text.charAt(i);
  const escapeString =
    c === "'" &&
    /[eE]/.test(text.charAt(i - 1)) &&
    !/\w/.test(text.charAt(i - 2));
  if (escapeString || c === '$' || c === '\\')
    throw rejected('UNSUPPORTED_QUOTING');
  if (c === '(') return depth + 1;
  return c === ')' ? depth - 1 : depth;
}

/**
 * 모델이 만든 SQL을 실행 전에 거른다. 보안은 DB 쪽(읽기 전용 로그인·뷰 권한·한 문장 실행·롤백)이 지키고,
 * 여기서는 감싸기(`SELECT * FROM (…) WHERE 행 크기 LIMIT`)를 빠져나갈 수 없는 한 문장 SELECT만 넘긴다
 */
export function checkStatsSql(raw: string): string {
  const text = raw.trim();
  if (!text || text.length > 4000) throw rejected('LENGTH');
  if (!/^(select|with)\b/i.test(text)) throw rejected('NOT_SELECT');
  // 여러 문장·주석은 감싸기를 깨뜨릴 수 있다. 문자열 안의 ;도 함께 거절한다
  if (/;|--|\/\*/.test(text)) throw rejected('MULTIPLE_OR_COMMENT');
  assertWrappable(text);
  return text;
}

/** 행 하나의 글자 크기 상한. 이보다 크면 DB가 오류를 낸다(stats.row_too_large, 마이그레이션 0021) */
export const STATS_ROW_BYTES = 65536;
/**
 * 행 상한 + 1개까지 읽어 잘렸는지 안다. 큰 칸이 Node로 오면 드라이버가 문자열 최대 길이를 넘겨
 * 잡을 수 없는 예외로 프로세스가 죽으므로 DB에서 행 크기를 먼저 막는다. `stats_ask.*`라 같은 이름의 열과 헷갈리지 않는다
 */
export const wrapStatsSql = (sql: string) =>
  `SELECT * FROM (\n${sql}\n) AS stats_ask\nWHERE CASE WHEN octet_length(ROW(stats_ask.*)::text) > ${STATS_ROW_BYTES} THEN stats.row_too_large() ELSE true END\nLIMIT ${STATS_ROW_LIMIT + 1}`;

/** 숫자형은 number. 안전 정수 밖·NaN이면 실패시킨다(통계 요약의 int()와 같은 기준) → 422 INVALID */
const toNumber = (value: string) => {
  const n = Number(value);
  if (!Number.isFinite(n) || (Number.isInteger(n) && !Number.isSafeInteger(n)))
    throw new RangeError('UNSAFE_NUMBER');
  return n;
};
const toBoolean = (value: string) => value === 't';
const asText = (value: string) => value;
const PARSERS = new Map<number, (value: string) => string | number | boolean>([
  [16, toBoolean],
  ...[20, 21, 23, 700, 701, 1700].map((oid) => [oid, toNumber] as const), // int8·int2·int4·float4·float8·numeric
]);
/** 결과 칸 해석 (pg getTypeParser). 날짜·시각·배열 등 나머지는 DB 글자 그대로 → 서버 시간대로 바뀌지 않는다 */
export const parseCell = (oid: number) => PARSERS.get(oid) ?? asText;

const list = (values: readonly string[]) => values.join(' · ');
/** 뷰 설명은 마이그레이션 0021과 같아야 한다. 상태 값은 스키마 enum에서 가져와 어긋나지 않게 한다 */
export const STATS_ASK_PROMPT = `너는 3D 출력 주문 서비스의 통계 질문을 PostgreSQL SELECT 한 문장으로 바꾼다.

쓸 수 있는 뷰 (stats 스키마만):
- stats.orders: order_no, status(${list(orderStatus.enumValues)}), payment_status(${list(paymentStatus.enumValues)}), created_at(접수 시각 timestamptz), created_on(접수일, 한국 날짜), items_total_krw, total_krw(공급가 합계), vat_krw, remake_count(되돌림 횟수), remake_charge_krw, lead_time_business_days, items_count
- stats.order_items: order_no, item_no, order_status, ordered_at, ordered_on(한국 날짜), material_code, quantity, layer_height_mm, finish_codes(배열), pricing_source(ENGINE · MANUAL), unit_price_krw, line_total_krw(공급가), remake_count
- stats.quotes: quote_no, status(${list(quoteStatus.enumValues)}), is_member, revision_no, created_at, created_on(한국 날짜), expires_at, items_count, total_krw(현재 리비전 공급가), vat_krw
- stats.revenue: 매출 원장. occurred_at, occurred_on(결제·환불일, 한국 날짜), kind(ORDER 주문 결제 · REMAKE 재제작 추가 청구 입금 · REFUND 환불, 음수), order_no, amount_krw(공급가)

규칙:
- SELECT 한 문장(WITH 가능). 세미콜론·주석을 쓰지 않는다. 위 뷰 말고 다른 테이블·스키마·함수로 데이터를 읽지 않는다
- 날짜는 한국 날짜 칸(created_on 등)으로 거른다. 오늘은 입력의 today다
- 매출은 stats.revenue의 amount_krw 합(환불이 음수라 그대로 더하면 순매출), 금액은 모두 공급가(원)
- 결과는 200행 이하가 되게 집계하고, 열 이름은 영문 snake_case로 뜻이 드러나게 붙인다
- 이 뷰들로 답할 수 없는 질문(개인정보, 수정·삭제 요청, 관계없는 질문)은 sql을 null로, unsupportedReason에 한국어 한 문장으로 이유를 쓴다`;
