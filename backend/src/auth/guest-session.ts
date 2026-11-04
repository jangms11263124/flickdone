import { randomBytes } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import { and, eq, gt, inArray, isNull, lt, sql } from 'drizzle-orm';
import type { Request } from 'express';
import { ApiError } from '../common/api-error';
import type { Tx } from '../common/idempotency.service';
import { uuidv7 } from '../common/uuid';
import type { Db } from '../db/drizzle.module';
import { guestSessions } from '../db/schema';
import { sha256Hex } from './auth-crypto';

/** 비회원 세션 쿠키 (docs/api.md 2장 비회원 세션). DB에는 토큰 해시만 저장한다 */
export const GUEST_COOKIE = 'orinu_guest';
const SESSION_TTL_DAYS = 30;

/** 비회원 가능 API를 로그인도 유효한 세션도 없이 부름 (docs/api.md 11장) */
export const guestSessionRequired = () =>
  new ApiError(
    HttpStatus.UNAUTHORIZED,
    'GUEST_SESSION_REQUIRED',
    '로그인하거나 비회원 세션을 시작한 뒤 다시 요청하세요',
  );

// 만료 판단은 DB 시각으로 (ERD 3.10)
const alive = and(
  isNull(guestSessions.closedAt),
  gt(guestSessions.expiresAt, sql`now()`),
);

function readToken(request: Request): string | null {
  const token = (request.headers.cookie ?? '')
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${GUEST_COOKIE}=`))
    ?.slice(GUEST_COOKIE.length + 1);
  return token && token.length <= 512 ? token : null;
}

const cookieOptions = {
  httpOnly: true,
  secure: true,
  sameSite: 'strict',
  path: '/',
} as const;

// 쿠키 Max-Age를 서버 만료(마지막 활동 + 30일)와 맞춘다
function sendCookie(request: Request, token: string) {
  request.res?.cookie(GUEST_COOKIE, token, {
    ...cookieOptions,
    maxAge: SESSION_TTL_DAYS * 86_400_000,
  });
}

/** 새 비회원 세션을 만들고 쿠키를 내린다 (POST /guest-session). DB에는 토큰 해시만 */
export async function createGuestSession(db: Db, request: Request) {
  const token = randomBytes(32).toString('base64url');
  await db.insert(guestSessions).values({
    id: uuidv7(),
    tokenHash: sha256Hex(token),
    expiresAt: sql`now() + make_interval(days => ${SESSION_TTL_DAYS})`,
  });
  sendCookie(request, token);
}

/** 닫힌 세션의 쿠키를 지운다 (가져오기로 세션에 남은 것이 없을 때) */
export function clearGuestCookie(request: Request) {
  request.res?.clearCookie(GUEST_COOKIE, cookieOptions);
}

/**
 * 가져오기: 쿠키의 열린 세션 행을 배타 잠금한다 (ERD 5.12 가져오기 잠금 순서 1). 쿠키가 없거나 모르는 토큰·만료·닫힘이면 null.
 * 잠금 중에는 같은 세션의 비회원 쓰기(공유 잠금)가 기다린다
 */
export async function lockCookieSession(
  tx: Tx,
  request: Request,
): Promise<string | null> {
  const token = readToken(request);
  if (!token) return null;
  const [session] = await tx
    .select({ id: guestSessions.id })
    .from(guestSessions)
    .where(and(eq(guestSessions.tokenHash, sha256Hex(token)), alive))
    .for('update');
  return session?.id ?? null;
}

/**
 * 쿠키의 비회원 세션 id. 쿠키가 없거나 세션이 만료·닫혔으면 null. 업무 트랜잭션 밖에서 부른다.
 * 활동 시각(마지막 활동 + 30일)은 1분에 한 번만, 행이 잠겨 있으면 기다리지 않고 다음 기회에 갱신한다.
 * 갱신했을 때만 쿠키 Max-Age를 서버 만료와 맞춘다 (ERD 5장 활동 시각 갱신)
 */
export async function touchGuestSession(
  db: Db,
  request: Request,
): Promise<string | null> {
  const token = readToken(request);
  if (!token) return null;
  const tokenHash = sha256Hex(token);
  const stale = db
    .select({ id: guestSessions.id })
    .from(guestSessions)
    .where(
      and(
        eq(guestSessions.tokenHash, tokenHash),
        alive,
        lt(guestSessions.lastSeenAt, sql`now() - interval '1 minute'`),
      ),
    )
    .for('update', { skipLocked: true });
  const [touched] = await db
    .update(guestSessions)
    .set({
      lastSeenAt: sql`now()`,
      expiresAt: sql`now() + make_interval(days => ${SESSION_TTL_DAYS})`,
    })
    .where(inArray(guestSessions.id, stale))
    .returning({ id: guestSessions.id });
  if (touched) {
    sendCookie(request, token);
    return touched.id;
  }
  const [session] = await db
    .select({ id: guestSessions.id })
    .from(guestSessions)
    .where(and(eq(guestSessions.tokenHash, tokenHash), alive));
  return session?.id ?? null;
}

/**
 * 쓰기 트랜잭션에서 비회원 세션 행을 잠근다 (ERD 1.5 잠금 순서: 사용자 → 비회원 세션 → 파일 → 견적).
 * 상한을 검사하는 요청(업로드 URL 발급·견적 생성)·가져오기는 배타, 그 밖의 쓰기는 공유. 만료·닫혔으면 false
 */
export async function lockGuestSession(
  tx: Tx,
  id: string,
  exclusive = false,
): Promise<boolean> {
  const [session] = await tx
    .select({ id: guestSessions.id })
    .from(guestSessions)
    .where(and(eq(guestSessions.id, id), alive))
    .for(exclusive ? 'update' : 'share');
  return session !== undefined;
}
