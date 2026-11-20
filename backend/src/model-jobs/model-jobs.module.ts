import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env';
import { Nl3dInterpretationProvider } from '../ai/nl3d-interpretation.types';
import { QwenNl3dInterpretationProvider } from '../ai/qwen-nl3d-interpretation.provider';
import { ModelInterpretationService } from './model-interpretation.service';
import { AuthModule } from '../auth/auth.module';
import { StorageModule } from '../storage/storage.module';
import { PubSubModule } from '../pubsub/pubsub.module';
import { ModelJobCpuPublisher } from './model-job-cpu-publisher';
import { GpuJobsController } from './gpu-jobs.controller';
import { GpuJobsService } from './gpu-jobs.service';
import { ModelJobWatcher } from './model-job-watcher';
import { ModelJobsController } from './model-jobs.controller';
import { ModelJobsService } from './model-jobs.service';
import { ModelJobResultsService } from './model-job-results.service';
import { MasterModeAdminController } from './master-mode/master-mode-admin.controller';
import { MasterModeAdminService } from './master-mode/master-mode-admin.service';
import { MasterModeService } from './master-mode/master-mode.service';

/** 자연어 3D 작업 (ERD 10장): 고객·GPU API, 점유·마감 감시기, CPU 단계 전용 발행기, 시연 모드 */
@Module({
  imports: [AuthModule, StorageModule, PubSubModule],
  controllers: [
    ModelJobsController,
    GpuJobsController,
    MasterModeAdminController,
  ],
  providers: [
    MasterModeService,
    MasterModeAdminService,
    ModelJobsService,
    ModelJobResultsService,
    GpuJobsService,
    ModelJobWatcher,
    ModelJobCpuPublisher,
    ModelInterpretationService,
    {
      provide: Nl3dInterpretationProvider,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        new QwenNl3dInterpretationProvider({
          enabled: config.get('AI_MVP_ENABLE_MODEL', { infer: true }) === '1',
          baseUrl: config.get('QWEN_BASE_URL', { infer: true }),
          apiKey: config.get('QWEN_API_KEY', { infer: true }),
          model: config.get('QWEN_MODEL', { infer: true }),
          maxCalls: config.get('AI_MVP_MAX_MODEL_CALLS', { infer: true }),
          callLimitMode: config.get('AI_MODEL_CALL_LIMIT_MODE', {
            infer: true,
          }),
        }),
    },
  ],
})
export class ModelJobsModule {}
