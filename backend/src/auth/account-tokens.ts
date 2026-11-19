import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Tx } from '../common/idempotency.service';
import { uuidv7 } from '../common/uuid';
import { refreshFamilies, refreshTokens, userTokens } from '../db/schema';
import type { Mail } from '../mail/mailer';
import { randomToken, sha256Hex } from './auth-crypto';
import type { Role } from './auth.guard';
import {
  INVITE_TOKEN_TTL_SECONDS,
  PASSWORD_RESET_TOKEN_TTL_SECONDS,
} from './auth.constants';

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

const TOKEN_TTL_SECONDS = {
  INVITE: INVITE_TOKEN_TTL_SECONDS,
  PASSWORD_RESET: PASSWORD_RESET_TOKEN_TTL_SECONDS,
} as const;

/** 이전 초대·재설정 링크를 폐기하고 새 토큰을 만든다 → 마지막 링크만 쓸 수 있다. 원문은 메일에만 쓰고 DB에는 해시만 (ERD 5.3) */
export async function issueUserToken(
  tx: Tx,
  userId: string,
  purpose: keyof typeof TOKEN_TTL_SECONDS,
): Promise<string> {
  await revokeUserTokens(tx, userId);
  const raw = randomToken();
  await tx.insert(userTokens).values({
    id: uuidv7(),
    userId,
    purpose,
    tokenHash: sha256Hex(raw),
    expiresAt: sql`now() + make_interval(secs => ${TOKEN_TTL_SECONDS[purpose]})`,
  });
  return raw;
}

/** 프론트의 초대 수락 화면 주소 (docs/screens.md `/accept-invite?token=…`) */
export function inviteLink(appOrigin: string, token: string): string {
  return tokenLink(appOrigin, '/accept-invite', token);
}

function tokenLink(appOrigin: string, path: string, token: string): string {
  const url = new URL(path, appOrigin);
  url.searchParams.set('token', token);
  return url.href;
}

/**
 * 재설정 화면 주소 (docs/screens.md 4장 메일 링크 주소). 고객은 `/password-reset?token=…`,
 * 운영자 · 관리자는 관리자 로그인 쪽 `/backoffice/password-reset?token=…`이다.
 * 프론트는 로그인 창이 둘이라(고객 · 관리자) 계정 역할에 맞는 쪽으로 보내야 바꾼 뒤 그 계정이 로그인할 창으로 이어진다
 */
export function passwordResetLink(
  appOrigin: string,
  role: Role,
  token: string,
): string {
  return tokenLink(
    appOrigin,
    role === 'CUSTOMER' ? '/password-reset' : '/backoffice/password-reset',
    token,
  );
}

export function passwordResetMail(
  appOrigin: string,
  to: string,
  role: Role,
  token: string,
): Mail {
  return {
    to,
    subject: '[flickdone] 비밀번호 재설정',
    text: [
      '비밀번호 재설정을 요청하셨습니다.',
      '아래 링크에서 새 비밀번호를 정하세요. 링크는 1시간 동안 한 번만 쓸 수 있습니다.',
      '요청하지 않았다면 이 메일을 무시하세요. 비밀번호는 바뀌지 않습니다.',
      '',
      passwordResetLink(appOrigin, role, token),
    ].join('\n'),
  };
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
