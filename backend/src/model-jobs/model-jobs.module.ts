import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { StorageModule } from '../storage/storage.module';
import { GpuJobsController } from './gpu-jobs.controller';
import { GpuJobsService } from './gpu-jobs.service';
import { ModelJobWatcher } from './model-job-watcher';
import { ModelJobsController } from './model-jobs.controller';
import { ModelJobsService } from './model-jobs.service';

/** 자연어 3D 작업 (ERD 10장): 고객 API, GPU 워커 내부 API, 점유·마감 감시기. CPU 단계 발행기는 212 워커 연결에서 붙인다 */
@Module({
  imports: [AuthModule, StorageModule],
  controllers: [ModelJobsController, GpuJobsController],
  providers: [ModelJobsService, GpuJobsService, ModelJobWatcher],
})
export class ModelJobsModule {}
