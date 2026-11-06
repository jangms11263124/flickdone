import { ApiError } from '../common/api-error';
import { checkStatsSql, parseCell, wrapStatsSql } from './stats-sql';

const reason = (sql: string) => {
  try {
    checkStatsSql(sql);
  } catch (e) {
    if (e instanceof ApiError) return [e.code, e.details.reason];
    throw e;
  }
  return null;
};

describe('자연어 통계 SQL 사전 검사 (S15P31D110-197)', () => {
  it.each([
    'SELECT count(*) FROM stats.orders',
    '  with m AS (SELECT 1 AS n) select n from m  ',
    "SELECT status FROM stats.orders WHERE status = 'RECEIVED'",
    `SELECT ')(' AS p, 'it''s (' AS t, "a(b" FROM stats.orders`,
    "SELECT count(*) FROM stats.orders WHERE created_on >= date'2026-11-01'",
  ])('한 문장 SELECT·WITH는 통과: %s', (sql) => {
    expect(reason(sql)).toBeNull();
    expect(checkStatsSql(sql)).toBe(sql.trim());
  });

  it.each([
    ['', 'LENGTH'],
    ['SELECT 1 '.repeat(500), 'LENGTH'],
    ['DELETE FROM orders', 'NOT_SELECT'],
    ['selected', 'NOT_SELECT'],
    ['SELECT 1; DROP TABLE orders', 'MULTIPLE_OR_COMMENT'],
    ['SELECT 1 -- ) x', 'MULTIPLE_OR_COMMENT'],
    ['SELECT 1 /* */', 'MULTIPLE_OR_COMMENT'],
    ["SELECT ';'", 'MULTIPLE_OR_COMMENT'],
    // 감싼 괄호를 닫고 UNION으로 빠져나가 행 크기 검사를 피하려는 문장
    [
      "SELECT repeat('x', 9) AS a) AS q UNION ALL SELECT * FROM (SELECT 1 AS a",
      'UNBALANCED',
    ],
    ['SELECT (1', 'UNBALANCED'],
    ["SELECT 'abc", 'UNBALANCED'],
    [String.raw`SELECT E'\'') x'`, 'UNSUPPORTED_QUOTING'],
    ['SELECT $q$)$q$', 'UNSUPPORTED_QUOTING'],
    [String.raw`SELECT 1 \ 2`, 'UNSUPPORTED_QUOTING'],
  ])('거절: %s → %s', (sql, code) => {
    expect(reason(sql)).toEqual(['STATS_QUERY_REJECTED', code]);
  });

  it('행 크기를 DB에서 막고 행 상한 + 1개까지 읽도록 감싼다', () => {
    expect(wrapStatsSql('SELECT 1').split('\n')).toEqual([
      'SELECT * FROM (',
      'SELECT 1',
      ') AS stats_ask',
      'WHERE CASE WHEN octet_length(ROW(stats_ask.*)::text) > 65536 THEN stats.row_too_large() ELSE true END',
      'LIMIT 201',
    ]);
  });

  it.each([
    [23, '42', 42],
    [1700, '12.5', 12.5],
    [16, 't', true],
    [16, 'f', false],
    [1082, '2026-11-06', '2026-11-06'], // 날짜는 시간대 변환 없이
  ])('칸 변환 oid %i: %s', (oid, value, expected) => {
    expect(parseCell(oid)(value)).toBe(expected);
  });

  it.each(['9007199254740993', 'NaN'])(
    '정밀도를 잃는 숫자(%s)는 실패시킨다',
    (value) => {
      expect(() => parseCell(1700)(value)).toThrow('UNSAFE_NUMBER');
    },
  );
});
