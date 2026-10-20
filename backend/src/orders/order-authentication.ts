import { Injectable, HttpStatus } from '@nestjs/common';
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
