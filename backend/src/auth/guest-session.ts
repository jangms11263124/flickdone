import { and, eq, gt, isNull } from 'drizzle-orm';
import type { Request } from 'express';
import type { Db } from '../db/drizzle.module';
import { guestSessions } from '../db/schema';
import { sha256Hex } from './auth-crypto';

/** 비회원 세션 쿠키 (docs/api.md 2장 비회원 세션). DB에는 토큰 해시만 저장한다 */
export const GUEST_COOKIE = 'orinu_guest';
const SESSION_TTL_MS = 30 * 86_400_000;

/**
 * 쿠키의 비회원 세션을 마지막 활동 + 30일로 연장하고 쿠키 Max-Age도 맞춘다.
 * 쿠키가 없거나 세션이 만료·닫혔으면 null. 쿠키로 인증하므로 부르기 전에 CSRF 헤더를 확인한다
 */
export async function touchGuestSession(
  db: Db,
  request: Request,
): Promise<string | null> {
  const token = (request.headers.cookie ?? '')
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${GUEST_COOKIE}=`))
    ?.slice(GUEST_COOKIE.length + 1);
  if (!token || token.length > 512) return null;
  const [session] = await db
    .update(guestSessions)
    .set({
      lastSeenAt: new Date(),
      expiresAt: new Date(Date.now() + SESSION_TTL_MS),
    })
    .where(
      and(
        eq(guestSessions.tokenHash, sha256Hex(token)),
        gt(guestSessions.expiresAt, new Date()),
        isNull(guestSessions.closedAt),
      ),
    )
    .returning({ id: guestSessions.id });
  if (!session) return null;
  request.res?.cookie(GUEST_COOKIE, token, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: '/',
    maxAge: SESSION_TTL_MS,
  });
  return session.id;
}
