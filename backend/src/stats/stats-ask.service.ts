import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { maskIntakeLog } from '../ai/intake-log';
import type { AuthUser } from '../auth/auth.guard';
import { RateLimitService } from '../auth/rate-limit.service';
import { ApiError } from '../common/api-error';
import { loggableError } from '../common/api-exception.filter';
import { uuidv7 } from '../common/uuid';
import type { Env } from '../config/env';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { aiCallLogs } from '../db/schema';
import { StatsSqlModel } from './stats-ask.model';
import { StatsQueryRunner } from './stats-query.runner';
import { kstToday } from './stats-range';
import {
  checkStatsSql,
  STATS_ASK_PROMPT_VERSION,
  STATS_ROW_LIMIT,
} from './stats-sql';
import type { StatsAskCommand, StatsAskResponse } from './stats.schema';

/**
 * 자연어 통계 조회 (docs/api.md 9장 POST /admin/stats/ask, P2).
 * 판정 순서: 호출 제한 429 → 모델 503(설정·실패)·422(답할 수 없음) → SQL 사전 검사 422 → 실행 503(DB)·422(권한·시간·오류).
 * 모든 호출을 ai_call_logs(STATS_ASK)에 남긴다
 */
@Injectable()
export class StatsAskService {
  private readonly logger = new Logger(StatsAskService.name);
  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly rate: RateLimitService,
    private readonly model: StatsSqlModel,
    private readonly runner: StatsQueryRunner,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async ask(user: AuthUser, input: StatsAskCommand): Promise<StatsAskResponse> {
    await this.rate.consume(`stats-ask:${user.id}`, 10, 60);
    const started = Date.now();
    const log: Partial<typeof aiCallLogs.$inferInsert> = {
      kind: 'STATS_ASK',
      inputText: maskIntakeLog(input.question),
      promptVersion: STATS_ASK_PROMPT_VERSION,
      schemaValid: false,
    };
    try {
      const answer = await this.model.generate(
        input.question,
        kstToday(),
        AbortSignal.timeout(
          this.config.get('AI_MVP_MODEL_TIMEOUT_MS', { infer: true }),
        ),
      );
      // 질문에 쓴 개인정보가 SQL·이유 글로 옮겨 올 수 있어 원출력·SQL·이유도 질문처럼 가려 남긴다
      const masked = answer.sql === null ? null : maskIntakeLog(answer.sql);
      Object.assign(log, {
        model: answer.model,
        rawOutput: maskIntakeLog(answer.rawOutput),
        schemaValid: true,
        result: {
          sql: masked,
          unsupportedReason:
            answer.unsupportedReason === null
              ? null
              : maskIntakeLog(answer.unsupportedReason),
        },
      });
      if (answer.sql === null)
        throw new ApiError(
          422,
          'STATS_QUESTION_UNSUPPORTED',
          '이 질문은 통계로 답할 수 없습니다',
          { reason: answer.unsupportedReason },
        );
      const sql = checkStatsSql(answer.sql);
      const { columns, rows } = await this.runner.run(sql);
      const truncated = rows.length > STATS_ROW_LIMIT;
      log.result = {
        sql: masked,
        rowCount: Math.min(rows.length, STATS_ROW_LIMIT),
        truncated,
      };
      return {
        question: input.question,
        sql,
        columns,
        rows: rows.slice(0, STATS_ROW_LIMIT),
        truncated,
      };
    } catch (error) {
      log.error = error instanceof ApiError ? error.code : 'INTERNAL';
      throw error;
    } finally {
      log.latencyMs = Date.now() - started;
      // 기록 실패로 답을 버리지 않는다 (원인은 서버 로그)
      await this.db
        .insert(aiCallLogs)
        .values({ id: uuidv7(), kind: 'STATS_ASK', ...log })
        .catch((e: unknown) =>
          this.logger.warn(`STATS_ASK 기록 실패: ${loggableError(e)}`),
        );
    }
  }
}
