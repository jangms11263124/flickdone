import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env';
import {
  KakaoPubSub,
  PubSub,
  KakaoModelJobPubSub,
  MODEL_JOB_PUBSUB,
} from './pubsub';

@Module({
  providers: [
    { provide: PubSub, useClass: KakaoPubSub },
    {
      provide: MODEL_JOB_PUBSUB,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        new KakaoModelJobPubSub(config),
    },
  ],
  exports: [PubSub, MODEL_JOB_PUBSUB],
})
export class PubSubModule {}
