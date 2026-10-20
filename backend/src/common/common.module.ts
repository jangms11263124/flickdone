import { Global, Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { ApiExceptionFilter } from './api-exception.filter';
import { IdempotencyService } from './idempotency.service';

/** 모든 모듈이 쓰는 공통 기반: 에러 응답 형식, 멱등성 키 (docs/api.md 0장) */
@Global()
@Module({
  providers: [
    { provide: APP_FILTER, useClass: ApiExceptionFilter },
    IdempotencyService,
  ],
  exports: [IdempotencyService],
})
export class CommonModule {}
