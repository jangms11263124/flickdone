import { Injectable } from '@nestjs/common';
import { and, eq, gt, isNull } from 'drizzle-orm';
import type { Request } from 'express';
import {
  IntakeAuthentication,
  type IntakeActor,
} from '../ai/intake-authentication';
import {
  AccessTokenAuthenticator,
  lockActor,
  type AuthUser,
} from '../auth/auth.guard';
import { ApiError } from '../common/api-error';
import type { Tx } from '../common/idempotency.service';
import { guestSessions, quotes } from '../db/schema';

export type QuoteActor =
  IntakeActor | { kind: 'STAFF'; id: string; user: AuthUser };
export const quoteNotFound = () =>
  new ApiError(404, 'NOT_FOUND', '견적을 찾을 수 없습니다');

@Injectable()
export class QuoteAccess {
  constructor(
    private readonly intake: IntakeAuthentication,
    private readonly access: AccessTokenAuthenticator,
  ) {}

  async authenticate(req: Request, readOnly = false): Promise<QuoteActor> {
    if (readOnly && req.headers.authorization !== undefined) {
      const user = await this.access.authenticate(req);
      if (user.role !== 'CUSTOMER') return { kind: 'STAFF', id: user.id, user };
      return { kind: 'USER', id: user.id, tokenVersion: user.tokenVersion };
    }
    return this.intake.authenticate(req);
  }

  async lock(tx: Tx, actor: QuoteActor) {
    if (actor.kind === 'STAFF') return lockActor(tx, actor.user);
    if (actor.kind === 'USER')
      return lockActor(tx, {
        id: actor.id,
        role: 'CUSTOMER',
        tokenVersion: actor.tokenVersion,
      });
    const [session] = await tx
      .select({ id: guestSessions.id })
      .from(guestSessions)
      .where(
        and(
          eq(guestSessions.id, actor.id),
          gt(guestSessions.expiresAt, new Date()),
          isNull(guestSessions.closedAt),
        ),
      )
      .for('share');
    if (!session)
      throw new ApiError(401, 'UNAUTHORIZED', '비회원 세션이 만료되었습니다');
  }

  async owned(tx: Tx, actor: QuoteActor, quoteNo: string, lock = false) {
    let owner;
    if (actor.kind === 'USER') owner = eq(quotes.customerId, actor.id);
    if (actor.kind === 'GUEST') owner = eq(quotes.guestSessionId, actor.id);
    const query = tx
      .select()
      .from(quotes)
      .where(and(eq(quotes.quoteNo, quoteNo), owner, isNull(quotes.deletedAt)));
    const [quote] = lock ? await query.for('update') : await query;
    if (!quote) throw quoteNotFound();
    return quote;
  }
}
