import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import type { Env } from '../config/env';
import { MailModule } from '../mail/mail.module';
import { AccountWithdrawal } from './account-withdrawal';
import { AuthKeys } from './auth-crypto';
import { ACCESS_TOKEN_TTL_SECONDS } from './auth.constants';
import { AuthController } from './auth.controller';
import {
  AccessTokenAuthenticator,
  AuthGuard,
  RolesGuard,
  ServiceScopeGuard,
  ServiceTokenAuthenticator,
} from './auth.guard';
import { AuthService } from './auth.service';
import { GuestSessionController } from './guest-session.controller';
import { GuestSessionService } from './guest-session.service';
import { LoginThrottleService } from './login-throttle.service';
import { RateLimitService } from './rate-limit.service';
import { GuestCleanup } from './guest-cleanup';
import { RecordCleanup } from './record-cleanup';

const authKeys = {
  provide: AuthKeys,
  inject: [ConfigService],
  useFactory: (config: ConfigService<Env, true>) =>
    new AuthKeys(config.get('JWT_SECRET', { infer: true })),
};

@Module({
  imports: [
    MailModule,
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        secret: new AuthKeys(config.get('JWT_SECRET', { infer: true })).jwt,
        signOptions: {
          algorithm: 'HS256',
          expiresIn: ACCESS_TOKEN_TTL_SECONDS,
        },
        verifyOptions: { algorithms: ['HS256'] },
      }),
    }),
  ],
  controllers: [AuthController, GuestSessionController],
  providers: [
    authKeys,
    AuthService,
    GuestSessionService,
    AccessTokenAuthenticator,
    AuthGuard,
    RolesGuard,
    ServiceTokenAuthenticator,
    ServiceScopeGuard,
    LoginThrottleService,
    RateLimitService,
    GuestCleanup,
    RecordCleanup,
    AccountWithdrawal,
  ],
  // 다른 모듈의 컨트롤러가 @UseGuards(AuthGuard)·@RequireRoles·@RequireScopes를 쓰려면 이 모듈을 import
  exports: [
    AuthKeys,
    AccessTokenAuthenticator,
    AuthGuard,
    RolesGuard,
    ServiceTokenAuthenticator,
    ServiceScopeGuard,
    JwtModule,
    RateLimitService,
  ],
})
export class AuthModule {}
