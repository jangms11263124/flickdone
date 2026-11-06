import { ApiError } from '../common/api-error';
import { Client, type QueryConfig } from 'pg';
import { statsAskUnavailable } from './stats-ask.model';
import { parseCell, STATS_READER_ROLE, wrapStatsSql } from './stats-sql';

export const STATS_TIMEOUT_MS = 3000;
export type StatsRows = {
  columns: string[];
  rows: (string | number | boolean | null)[][];
};
const queryFailed = (reason: string) =>
  new ApiError(422, 'STATS_QUERY_FAILED', '조회를 실행하지 못했습니다', {
    reason,
  });
const errorCode = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
};

/**
 * 실행 오류 → 응답. 접속이 끊긴 것(PG 08·57P, Node 소켓 E…, 코드 없음)은 DB 문제라 503,
 * 문장이 낸 오류는 422(DB 오류 글은 주지 않음). 결과 칸 해석 실패(안전하지 않은 숫자)는 RangeError라 INVALID
 */
export function statsQueryError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (error instanceof RangeError) return queryFailed('INVALID');
  const code = errorCode(error);
  if (code === undefined || /^(08|57P|E)/.test(code))
    return statsAskUnavailable('DB_UNAVAILABLE');
  if (code === '42501' || code === '25006') return queryFailed('PERMISSION');
  if (code === '57014') return queryFailed('TIMEOUT');
  if (code === '54000') return queryFailed('TOO_LARGE');
  return queryFailed('INVALID');
}

/**
 * 모델이 만든 SQL을 읽기 전용 로그인(STATS_DATABASE_URL)으로 실행한다.
 * 접속한 계정 자체가 orinu_stats_reader 멤버여야 한다: 앱 계정에서 SET ROLE로 바꾸면 문장 안의
 * set_config('role')·query_to_xml로 앱 권한을 되찾을 수 있다. 요청마다 새로 접속해 세션 설정이 다음 요청에 남지 않게 한다
 */
export class StatsQueryRunner {
  constructor(
    private readonly url: string | undefined,
    private readonly appUser: string | undefined,
  ) {}

  async run(sql: string): Promise<StatsRows> {
    if (!this.url) throw statsAskUnavailable('NOT_CONFIGURED');
    const client = new Client({
      connectionString: this.url,
      connectionTimeoutMillis: STATS_TIMEOUT_MS,
      options: `-c statement_timeout=${STATS_TIMEOUT_MS} -c default_transaction_read_only=on -c timezone=Asia/Seoul`,
      types: { getTypeParser: parseCell },
    });
    try {
      await client.connect();
    } catch {
      await client.end().catch(() => undefined);
      throw statsAskUnavailable('DB_UNAVAILABLE');
    }
    try {
      await this.assertReader(client);
      // 확장 프로토콜은 한 문장만 받는다. 행 크기는 감싼 문장이 DB에서 막는다(wrapStatsSql)
      const query: QueryConfig & { queryMode: 'extended'; rowMode: 'array' } = {
        text: wrapStatsSql(sql),
        queryMode: 'extended',
        rowMode: 'array',
      };
      // 항상 롤백한다: 문장 안의 pg_notify(앱이 듣는 분석·견적 신호)와 세션 설정이 밖으로 나가지 않게
      await client.query('BEGIN READ ONLY');
      const result =
        await client.query<(string | number | boolean | null)[]>(query);
      await client.query('ROLLBACK');
      return {
        columns: result.fields.map((f) => f.name),
        rows: result.rows,
      };
    } catch (error) {
      throw statsQueryError(error);
    } finally {
      await client.end().catch(() => undefined);
    }
  }

  /**
   * 잘못 설정해 앱 계정·슈퍼유저·권한 있는 계정으로 접속했으면 실행하지 않는다.
   * orinu_stats_reader 말고 다른 역할 멤버이거나 역할·DB를 만들 수 있거나 행 보안을 넘는 계정도 거절
   */
  private async assertReader(client: Client) {
    let role:
      { name: string; reader: boolean; privileged: boolean } | undefined;
    try {
      const { rows } = await client.query<NonNullable<typeof role>>(
        `SELECT session_user AS name,
           pg_has_role(session_user, $1, 'MEMBER') AS reader,
           r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolbypassrls OR r.rolreplication
             OR EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid
                        WHERE m.member = r.oid AND g.rolname <> $1) AS privileged
         FROM pg_roles r WHERE r.rolname = session_user`,
        [STATS_READER_ROLE],
      );
      role = rows[0];
    } catch (error) {
      // 역할이 아직 없으면(마이그레이션 전, 42704) 설정 문제, 그 밖은 접속 문제
      if (errorCode(error) !== '42704') throw statsQueryError(error);
    }
    if (role?.reader && !role.privileged && role.name !== this.appUser) return;
    throw statsAskUnavailable('NOT_CONFIGURED');
  }
}
