import {
  Global,
  Inject,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import type { Env } from '../config/env';
import { PgListener } from './pg-listener';
import * as schema from './schema';

export const DRIZZLE = Symbol('DRIZZLE');
export const PG_POOL = Symbol('PG_POOL');

export type Db = NodePgDatabase<typeof schema>;

/**
 * 앱 전체가 쓰는 DB 연결 하나. 리포지토리는 `@Inject(DRIZZLE) private readonly db: Db`로 받는다.
 * 트랜잭션·행 잠금 규칙은 docs/erd.md 공통 규칙(잠금 순서)을 따른다.
 */
@Global()
@Module({
  providers: [
    {
      provide: PG_POOL,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        new Pool({
          connectionString: config.get('DATABASE_URL', { infer: true }),
          // 설계서의 점유·만료 판단은 DB 시각을 쓰므로 세션 시간대를 고정한다
          options: '-c timezone=UTC',
          // 연결이 모두 쓰이면 무한정 기다리지 않고 10초 뒤 실패한다 (complete는 저장소 작업 동안 연결을 쥔다). 풀 크기는 인프라 설정
          connectionTimeoutMillis: 10_000,
        }),
    },
    {
      provide: DRIZZLE,
      inject: [PG_POOL],
      useFactory: (pool: Pool): Db =>
        drizzle(pool, { schema, casing: 'snake_case' }),
    },
    PgListener,
  ],
  exports: [DRIZZLE, PG_POOL, PgListener],
})
export class DrizzleModule implements OnApplicationShutdown {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async onApplicationShutdown() {
    await this.pool.end();
  }
}
