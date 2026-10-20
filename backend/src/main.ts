import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module';
import type { Env } from './config/env';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.setGlobalPrefix('api/v1');
  app.enableShutdownHooks();
  const config = app.get(ConfigService<Env, true>);
  // 로그인·가입 제한이 실제 요청자 IP로 세어지게 (프록시 뒤면 홉 수만큼만 X-Forwarded-For를 믿음)
  const hops = config.get('TRUST_PROXY_HOPS', { infer: true });
  if (hops > 0) app.set('trust proxy', hops);
  await app.listen(config.get('PORT', { infer: true }));
}
void bootstrap();
