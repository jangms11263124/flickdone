import { Module } from '@nestjs/common';
import { KakaoPubSub, PubSub } from './pubsub';

@Module({
  providers: [{ provide: PubSub, useClass: KakaoPubSub }],
  exports: [PubSub],
})
export class PubSubModule {}
