import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthModule } from '../auth/auth.module';
import type { Env } from '../config/env';
import { QwenStatsSqlModel, StatsSqlModel } from './stats-ask.model';
import { StatsAskService } from './stats-ask.service';
import { StatsQueryRunner } from './stats-query.runner';
import { StatsController } from './stats.controller';
import { StatsService } from './stats.service';

@Module({
  imports: [AuthModule],
  controllers: [StatsController],
  providers: [
    StatsService,
    StatsAskService,
    {
      provide: StatsSqlModel,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        new QwenStatsSqlModel({
          enabled: config.get('AI_MVP_ENABLE_MODEL', { infer: true }) === '1',
          baseUrl: config.get('QWEN_BASE_URL', { infer: true }),
          apiKey: config.get('QWEN_API_KEY', { infer: true }),
          model: config.get('QWEN_MODEL', { infer: true }),
        }),
    },
    {
      provide: StatsQueryRunner,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        new StatsQueryRunner(
          config.get('STATS_DATABASE_URL', { infer: true }),
          decodeURIComponent(
            new URL(config.get('DATABASE_URL', { infer: true })).username,
          ),
        ),
    },
  ],
})
export class StatsModule {}
