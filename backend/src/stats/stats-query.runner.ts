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
      throw statsAskUnavailable('DB_UNAVAILABLE');
    }
    try {
      await this.assertReader(client);
      // 확장 프로토콜은 한 문장만 받는다.
      // shortcut: 한 칸의 크기 제한이 없다(repeat('x', 9억) 같은 값을 3초 안에 만들면 서버 메모리로 들어옴). 직원만·분당 10번이라 두고, 남용이 보이면 행 크기 검사로 감싼다

      const query: QueryConfig & { queryMode: 'extended'; rowMode: 'array' } = {
        text: wrapStatsSql(sql),
        queryMode: 'extended',
        rowMode: 'array',
      };
      const result =
        await client.query<(string | number | boolean | null)[]>(query);
      return {
        columns: result.fields.map((f) => f.name),
        rows: result.rows,
      };
    } catch (error) {
      if (error instanceof ApiError) throw error;
      const code = (error as { code?: unknown }).code;
      if (code === '42501' || code === '25006') throw queryFailed('PERMISSION');
      if (code === '57014') throw queryFailed('TIMEOUT');
      throw queryFailed('INVALID');
    } finally {
      await client.end().catch(() => undefined);
    }
  }

  /** 잘못 설정해 앱 계정·슈퍼유저로 접속했으면 실행하지 않는다 */
  private async assertReader(client: Client) {
    try {
      const { rows } = await client.query<{
        name: string;
        superuser: boolean;
        reader: boolean;
      }>(
        `SELECT session_user AS name, r.rolsuper AS superuser,
           pg_has_role(session_user, $1, 'MEMBER') AS reader
         FROM pg_roles r WHERE r.rolname = session_user`,
        [STATS_READER_ROLE],
      );
      const role = rows[0];
      if (role?.reader && !role.superuser && role.name !== this.appUser) return;
    } catch {
      // 역할이 아직 없으면(마이그레이션 전) 설정 문제와 같다
    }
    throw statsAskUnavailable('NOT_CONFIGURED');
  }
}
