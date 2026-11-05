import { Inject, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { AccessTokenAuthenticator } from '../auth/auth.guard';
import { assertCsrfHeader } from '../auth/csrf.guard';
import { guestSessionRequired, touchGuestSession } from '../auth/guest-session';
import { ApiError } from '../common/api-error';
import { DRIZZLE, type Db } from '../db/drizzle.module';

export { GUEST_COOKIE } from '../auth/guest-session';
export type IntakeActor =
  | { kind: 'USER'; id: string; tokenVersion: number }
  | { kind: 'GUEST'; id: string };

@Injectable()
export class IntakeAuthentication {
  constructor(
    private readonly accessToken: AccessTokenAuthenticator,
    @Inject(DRIZZLE) private readonly db: Db,
  ) {}

  async authenticate(request: Request): Promise<IntakeActor> {
    // Authorization가 있으면 실패한 토큰도 guest 쿠키로 우회하지 않는다.
    if (request.headers.authorization !== undefined)
      return this.customer(request);
    assertCsrfHeader(request);
    const session = await touchGuestSession(this.db, request);
    if (!session) throw guestSessionRequired();
    return { kind: 'GUEST', id: session };
  }

  /** 회원 고객만 (재주문처럼 비회원이 쓸 수 없는 요청). 토큰 없음·무효 401, 직원 403 */
  async customer(
    request: Request,
  ): Promise<Extract<IntakeActor, { kind: 'USER' }>> {
    const user = await this.accessToken.authenticate(request);
    if (user.role !== 'CUSTOMER')
      throw new ApiError(403, 'FORBIDDEN', '고객만 요청할 수 있습니다');
    return { kind: 'USER', id: user.id, tokenVersion: user.tokenVersion };
  }
}
