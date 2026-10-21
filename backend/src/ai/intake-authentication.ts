import { Inject, Injectable } from '@nestjs/common';
import { and, eq, gt, isNull } from 'drizzle-orm';
import type { Request } from 'express';
import { AccessTokenAuthenticator } from '../auth/auth.guard';
import { sha256Hex } from '../auth/auth-crypto';
import { ApiError } from '../common/api-error';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { guestSessions } from '../db/schema';

export const GUEST_COOKIE = 'orinu_guest';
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
    if (request.headers.authorization !== undefined) {
      const user = await this.accessToken.authenticate(request);
      if (user.role !== 'CUSTOMER')
        throw new ApiError(403, 'FORBIDDEN', '고객만 요청할 수 있습니다');
      return { kind: 'USER', id: user.id, tokenVersion: user.tokenVersion };
    }
    if (request.get('X-Requested-With') !== 'XMLHttpRequest')
      throw new ApiError(
        403,
        'FORBIDDEN',
        '비회원 요청 확인 헤더가 필요합니다',
      );
    const token = (request.headers.cookie ?? '')
      .split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${GUEST_COOKIE}=`))
      ?.slice(GUEST_COOKIE.length + 1);
    if (!token || token.length > 512)
      throw new ApiError(401, 'UNAUTHORIZED', '인증이 필요합니다');
    const expiresAt = new Date(Date.now() + 30 * 86400000);
    const [session] = await this.db
      .update(guestSessions)
      .set({ lastSeenAt: new Date(), expiresAt })
      .where(
        and(
          eq(guestSessions.tokenHash, sha256Hex(token)),
          gt(guestSessions.expiresAt, new Date()),
          isNull(guestSessions.closedAt),
        ),
      )
      .returning({ id: guestSessions.id });
    if (!session)
      throw new ApiError(401, 'UNAUTHORIZED', '비회원 세션이 만료되었습니다');
    request.res?.cookie(GUEST_COOKIE, token, {
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      path: '/',
      maxAge: 30 * 86400000,
    });
    return { kind: 'GUEST', id: session.id };
  }
}
