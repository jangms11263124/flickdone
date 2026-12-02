import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AddressesModule } from './addresses/addresses.module';
import { AiIntakeModule } from './ai/ai-intake.module';
import { AuthModule } from './auth/auth.module';
import { CommonModule } from './common/common.module';
import { validateEnv } from './config/env';
import { DrizzleModule } from './db/drizzle.module';
import { ExhibitsModule } from './exhibits/exhibits.module';
import { FilesModule } from './files/files.module';
import { HealthModule } from './health/health.module';
import { ModelJobsModule } from './model-jobs/model-jobs.module';
import { NotificationsModule } from './notifications/notifications.module';
import { OrdersModule } from './orders/orders.module';
import { PolicyModule } from './policy/policy.module';
import { ReviewModule } from './review/review.module';
import { StatsModule } from './stats/stats.module';
import { UsersModule } from './users/users.module';
import { QuotesModule } from './quotes/quotes.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      // 루트 .env를 함께 읽음 (docs/GIT_CONVENTION.md 5장: cp .env.example .env)
      envFilePath: ['.env', '../.env'],
      validate: validateEnv,
    }),
    DrizzleModule,
    CommonModule,
    AuthModule,
    AddressesModule,
    FilesModule,
    HealthModule,
    NotificationsModule,
    OrdersModule.withAuth(),
    PolicyModule,
    ReviewModule,
    StatsModule,
    UsersModule,
    AiIntakeModule,
    QuotesModule,
    ModelJobsModule,
    ExhibitsModule,
  ],
})
export class AppModule {}
