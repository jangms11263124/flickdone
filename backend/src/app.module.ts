import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { validateEnv } from './config/env';
import { DrizzleModule } from './db/drizzle.module';
import { HealthModule } from './health/health.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      // 루트 .env를 함께 읽음 (docs/GIT_CONVENTION.md 5장: cp .env.example .env)
      envFilePath: ['.env', '../.env'],
      validate: validateEnv,
    }),
    DrizzleModule,
    HealthModule,
  ],
})
export class AppModule {}
