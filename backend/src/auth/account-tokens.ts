import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Tx } from '../common/idempotency.service';
import { uuidv7 } from '../common/uuid';
import { refreshFamilies, refreshTokens, userTokens } from '../db/schema';
import type { Mail } from '../mail/mailer';
import { randomToken, sha256Hex } from './auth-crypto';
import { INVITE_TOKEN_TTL_SECONDS } from './auth.constants';

/** 쓰지 않은 초대·재설정 토큰을 모두 폐기한다 (ERD 5.9) */
export async function revokeUserTokens(tx: Tx, userId: string): Promise<void> {
  await tx
    .update(userTokens)
    .set({ revokedAt: sql`now()` })
    .where(
      and(
        eq(userTokens.userId, userId),
        isNull(userTokens.usedAt),
        isNull(userTokens.revokedAt),
      ),
    );
}

/** 사용자의 로그인 묶음과 refresh 토큰을 모두 폐기한다 (ERD 5.8 사용자 전체 폐기) */
export async function revokeSessions(tx: Tx, userId: string): Promise<void> {
  await tx
    .update(refreshFamilies)
    .set({ revokedAt: sql`now()` })
    .where(
      and(
        eq(refreshFamilies.userId, userId),
        isNull(refreshFamilies.revokedAt),
      ),
    );
  await tx
    .update(refreshTokens)
    .set({ revokedAt: sql`now()` })
    .where(
      and(eq(refreshTokens.userId, userId), isNull(refreshTokens.revokedAt)),
    );
}

/** 이전 초대 링크를 폐기하고 새 초대 토큰을 만든다. 원문은 메일에만 쓰고 DB에는 해시만 (ERD 5.3) */
export async function issueInviteToken(
  tx: Tx,
  userId: string,
): Promise<string> {
  await revokeUserTokens(tx, userId);
  const raw = randomToken();
  await tx.insert(userTokens).values({
    id: uuidv7(),
    userId,
    purpose: 'INVITE',
    tokenHash: sha256Hex(raw),
    expiresAt: sql`now() + make_interval(secs => ${INVITE_TOKEN_TTL_SECONDS})`,
  });
  return raw;
}

/** 프론트의 초대 수락 화면 주소 (docs/screens.md `/accept-invite?token=…`) */
export function inviteLink(appOrigin: string, token: string): string {
  const url = new URL('/accept-invite', appOrigin);
  url.searchParams.set('token', token);
  return url.href;
}

export function inviteMail(appOrigin: string, to: string, token: string): Mail {
  return {
    to,
    subject: '[flickdone] 운영자 계정 초대',
    text: [
      'flickdone 운영자 계정에 초대되었습니다.',
      '아래 링크에서 비밀번호를 정하면 로그인할 수 있습니다. 링크는 7일 동안 쓸 수 있습니다.',
      '',
      inviteLink(appOrigin, token),
    ].join('\n'),
  };
}
