import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ModelJobsController } from './model-jobs.controller';
import { ModelJobsService } from './model-jobs.service';

/** 자연어 3D 작업 (ERD 10장). GPU 내부 API·CPU 단계 발행기는 같은 모듈에 이어 붙인다 */
@Module({
  imports: [AuthModule],
  controllers: [ModelJobsController],
  providers: [ModelJobsService],
})
export class ModelJobsModule {}
