import { Injectable, HttpStatus } from '@nestjs/common';
import { AccessTokenAuthenticator } from '../auth/auth.guard';
import type { Request } from 'express';
import { ApiError } from '../common/api-error';

/** 주문 모듈 내부 타입. JWT claim이나 req.user의 외부 계약을 정하지 않는다. */
export type OrderActor = {
  userId: string;
  role: 'CUSTOMER' | 'OPERATOR' | 'ADMIN';
  tokenVersion: number;
};

/** 인증 담당이 서명·만료 등을 검증한 결과를 연결한다. 헤더의 사용자 ID는 신뢰하지 않는다. */
export abstract class OrderAuthentication {
  abstract authenticate(request: Request): Promise<OrderActor>;
}

@Injectable()
export class UnconfiguredOrderAuthentication extends OrderAuthentication {
  authenticate(): Promise<OrderActor> {
    return Promise.reject(
      new ApiError(
        HttpStatus.UNAUTHORIZED,
        'UNAUTHORIZED',
        '인증이 필요합니다',
      ),
    );
  }
}

/** 실제 로그인(access token)으로 주문 요청자를 확인한다. 앱은 `OrdersModule.withAuth()`로 이걸 쓴다 */
@Injectable()
export class AccessTokenOrderAuthentication extends OrderAuthentication {
  constructor(private readonly accessToken: AccessTokenAuthenticator) {
    super();
  }

  async authenticate(request: Request): Promise<OrderActor> {
    const user = await this.accessToken.authenticate(request);
    return {
      userId: user.id,
      role: user.role,
      tokenVersion: user.tokenVersion,
    };
  }
}
