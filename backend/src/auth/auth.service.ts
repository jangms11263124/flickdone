import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { and, count, eq, gt, isNull, sql } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { ApiError } from '../common/api-error';
import type { Tx } from '../common/idempotency.service';
import { uuidv7 } from '../common/uuid';
import type { Env } from '../config/env';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import {
  refreshFamilies,
  refreshTokens,
  userConsents,
  userTokens,
  users,
} from '../db/schema';
import { errorCode, Mailer } from '../mail/mailer';
import {
  issueUserToken,
  passwordResetMail,
  revokeSessions,
  revokeUserTokens,
} from './account-tokens';
import {
  AuthKeys,
  dummyPasswordHash,
  hashPassword,
  normalizeEmail,
  publicId,
  randomToken,
  safeEqual,
  sha256Hex,
  verifyPassword,
} from './auth-crypto';
import {
  ACCEPT_INVITE_LIMIT,
  ACCESS_TOKEN_TTL_SECONDS,
  CONSENT_VERSIONS,
  PASSWORD_RESET_LIMIT,
  PASSWORD_RESET_MAILS_PER_HOUR,
  REFRESH_GRACE_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
  SESSION_REFRESH_TTL_SECONDS,
  SIGNUP_LIMIT,
  TRUSTED_DEVICE_COOKIE_PREFIX,
} from './auth.constants';
import type { AuthUser } from './auth.guard';
import {
  LoginThrottleService,
  type ThrottleSubject,
  type ThrottleTicket,
} from './login-throttle.service';
import { RateLimitService } from './rate-limit.service';

export type PublicUser = {
  publicId: string;
  email: string;
  role: 'CUSTOMER' | 'OPERATOR' | 'ADMIN';
  name: string | null;
};
export type AccessTokenPayload = { sub: string; tv: number };
export type SessionResult = {
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  rememberMe: boolean; // refresh 쿠키를 영속(14일)으로 줄지
  user: PublicUser;
};
export type Cookie = { name: string; value: string };

type SessionUser = PublicUser & { id: string; tokenVersion: number };

const sessionColumns = {
  id: users.id,
  publicId: users.publicId,
  email: users.email,
  role: users.role,
  name: users.name,
  tokenVersion: users.tokenVersion,
};
const meColumns = {
  publicId: users.publicId,
  email: users.email,
  role: users.role,
  name: users.name,
  phone: users.phone,
};

const invalidCredentials = () =>
  new ApiError(
    HttpStatus.UNAUTHORIZED,
    'INVALID_CREDENTIALS',
    '이메일 또는 비밀번호가 올바르지 않습니다',
  );
const unauthorized = () =>
  new ApiError(HttpStatus.UNAUTHORIZED, 'UNAUTHORIZED', '다시 로그인하세요');

/**
 * 로그인이 어느 쪽인지. customer는 고객(/login), backoffice는 운영자 · 관리자(/backoffice/login).
 * 쪽마다 refresh 쿠키를 따로 두어 한 브라우저에서 두 로그인을 함께 유지한다 (auth.constants STAFF_REFRESH_COOKIE)
 */
export type LoginAudience = 'customer' | 'backoffice';

/** 그 역할이 로그인하는 쪽. 고객은 customer, 운영자 · 관리자는 backoffice */
export function audienceOfRole(role: PublicUser['role']): LoginAudience {
  return role === 'CUSTOMER' ? 'customer' : 'backoffice';
}
const tokenInvalid = (message: string) =>
  new ApiError(HttpStatus.BAD_REQUEST, 'TOKEN_INVALID', message);

/** 잠근 계정 행의 해시로 비밀번호를 확인한다. 틀리면 401 INVALID_CREDENTIALS. DB를 쓰지 않아 트랜잭션 안에서 불러도 된다 */
export async function assertPassword(
  passwordHash: string | null,
  password: string,
): Promise<void> {
  const matched = await verifyPassword(
    password,
    passwordHash ?? (await dummyPasswordHash()),
  );
  if (!passwordHash || !matched) throw invalidCredentials();
}

/** 가입·로그인·토큰 갱신·로그아웃·초대 수락·비밀번호 재설정·내 정보 (docs/api.md 2장, docs/erd.md 5장) */
@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly appOrigin: string;

  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly jwt: JwtService,
    private readonly keys: AuthKeys,
    private readonly rateLimit: RateLimitService,
    private readonly throttle: LoginThrottleService,
    private readonly mailer: Mailer,
    config: ConfigService<Env, true>,
  ) {
    this.appOrigin = config.get('APP_ORIGIN', { infer: true });
  }

  /** 가입하면 바로 로그인 상태가 된다. 역할은 CUSTOMER 고정 */
  async signup(
    input: {
      email: string;
      password: string;
      name?: string | undefined;
      phone?: string | undefined;
    },
    ip: string,
  ): Promise<SessionResult & { device: Cookie }> {
    await this.rateLimit.consume(
      `SIGNUP:IP:${this.keys.subjectHash(ip)}`,
      SIGNUP_LIMIT.count,
      SIGNUP_LIMIT.windowSeconds,
    );
    const email = normalizeEmail(input.email);
    const passwordHash = await hashPassword(input.password);
    // 회원 행과 약관 동의 기록(ERD 5.13)은 한 트랜잭션. 요청 검증이 둘 다 true를 보장한다
    const user = await this.db.transaction(async (tx) => {
      const [created] = await tx
        .insert(users)
        .values({
          id: uuidv7(),
          publicId: publicId('usr'),
          email,
          passwordHash,
          name: input.name ?? null,
          phone: input.phone ?? null,
          role: 'CUSTOMER',
          status: 'ACTIVE',
        })
        .onConflictDoNothing({ target: users.email })
        .returning(sessionColumns);
      if (!created) return undefined;
      await tx.insert(userConsents).values(
        (
          Object.keys(CONSENT_VERSIONS) as (keyof typeof CONSENT_VERSIONS)[]
        ).map((kind) => ({
          id: uuidv7(),
          userId: created.id,
          kind,
          version: CONSENT_VERSIONS[kind],
        })),
      );
      return created;
    });
    if (!user) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'EMAIL_ALREADY_EXISTS',
        '이미 가입된 이메일입니다',
      );
    }
    const session = await this.startSession(user, true); // 가입 화면엔 로그인 유지 칸이 없어 예전처럼 14일 유지
    return { ...session, device: this.deviceCookie(email, user, null) };
  }

  /**
   * ACTIVE 계정만 로그인된다. 실패 이유와 계정 존재 여부는 응답에 드러내지 않는다 (ERD 5.4).
   * 실패 제한은 비밀번호 확인 전에 센다 (ERD 5.5).
   * audience를 주면 그쪽 계정만 받는다. 비밀번호가 맞아도 다른 쪽 계정이면 로그인 묶음을 만들기 전에 403 WRONG_LOGIN_AUDIENCE.
   * 쿠키를 주지 않아 그 브라우저에 이미 있는 다른 쪽 로그인을 덮어쓰지 않는다
   */
  async login(
    input: {
      email: string;
      password: string;
      rememberMe?: boolean | undefined;
    },
    ip: string,
    cookies: Record<string, string>,
    audience?: LoginAudience,
  ): Promise<SessionResult & { device: Cookie }> {
    const email = normalizeEmail(input.email);
    const [found] = await this.db
      .select({
        ...sessionColumns,
        passwordHash: users.passwordHash,
        status: users.status,
        deletedAt: users.deletedAt,
      })
      .from(users)
      .where(eq(users.email, email));

    const deviceId = found
      ? this.trustedDeviceId(cookies[this.deviceCookieName(email)], found)
      : null;
    const tickets = await this.throttle.beforeAttempt(
      this.throttleSubjects(email, ip, deviceId),
    );

    const matched = await verifyPassword(
      input.password,
      found?.passwordHash ?? (await dummyPasswordHash()),
    );
    if (
      !found?.passwordHash ||
      !matched ||
      found.status !== 'ACTIVE' ||
      found.deletedAt
    ) {
      throw invalidCredentials();
    }
    await this.throttle.onSuccess(tickets);
    if (audience && audienceOfRole(found.role) !== audience) {
      throw new ApiError(
        HttpStatus.FORBIDDEN,
        'WRONG_LOGIN_AUDIENCE',
        audience === 'customer'
          ? '운영자 계정은 관리자 로그인에서 로그인하세요'
          : '고객 계정은 고객 로그인에서 로그인하세요',
        { role: found.role },
      );
    }
    const user: SessionUser = {
      id: found.id,
      publicId: found.publicId,
      email: found.email,
      role: found.role,
      name: found.name,
      tokenVersion: found.tokenVersion,
    };
    const session = await this.startSession(user, input.rememberMe ?? false);
    return { ...session, device: this.deviceCookie(email, user, deviceId) };
  }

  /**
   * 로그인한 회원의 비밀번호 재확인을 로그인 실패와 같은 단위로 센다 (탈퇴 ERD 5.11). 실패 제한이면 429.
   * 트랜잭션 밖에서 부른다 → 계정 행을 잠근 채 연결을 하나 더 잡지 않는다(동시 요청이 연결 풀을 막지 않게).
   * 확인은 잠근 행의 해시로 assertPassword, 맞았으면 passwordConfirmed. 신뢰 기기 쿠키는 /auth 경로에만 실려 와 이메일 단위로 센다
   */
  beginPasswordCheck(email: string, ip: string): Promise<ThrottleTicket[]> {
    return this.throttle.beforeAttempt(this.throttleSubjects(email, ip, null));
  }

  /** 비밀번호가 맞았으면 센 이번 시도를 되돌린다 (로그인 성공과 같음) */
  passwordConfirmed(tickets: ThrottleTicket[]): Promise<void> {
    return this.throttle.onSuccess(tickets);
  }

  /** 로그인 실패 제한 단위 (ERD 5.5). 신뢰 기기는 이메일 단위로 막지 않고, 대신 기기 단위로 센다 */
  private throttleSubjects(
    email: string,
    ip: string,
    deviceId: string | null,
  ): ThrottleSubject[] {
    return [
      { unit: 'IP', key: `IP:${this.keys.subjectHash(ip)}` },
      {
        unit: 'EMAIL_IP',
        key: `EMAIL_IP:${this.keys.subjectHash([email, ip].join('|'))}`,
      },
      deviceId
        ? { unit: 'DEVICE', key: `DEVICE:${this.keys.subjectHash(deviceId)}` }
        : { unit: 'EMAIL', key: `EMAIL:${this.keys.subjectHash(email)}` },
    ];
  }

  /**
   * refresh 토큰 교체 (ERD 5.8). 로그인 묶음 행을 잠그고 판단한다.
   * 이미 쓴 토큰이 30초 안에 처음 다시 오면 `REFRESH_TOKEN_ROTATED`(묶음 유지), 그 밖의 재사용은 묶음 전체 폐기.
   * audience 쪽 refresh 쿠키의 토큰으로 갱신한다. 토큰 주인의 역할이 그쪽이 아니면(관리자용 쿠키가 생기기 전에 받은
   * 운영자의 고객 쿠키 등) 그 로그인 묶음을 끊고 401이라, 그쪽 로그인 창에서 다시 로그인한다
   */
  async refresh(
    rawToken: string | undefined,
    audience: LoginAudience = 'customer',
  ): Promise<Omit<SessionResult, 'user'>> {
    if (!rawToken) throw unauthorized();
    const tokenHash = sha256Hex(rawToken);
    const outcome = await this.db.transaction(async (tx) => {
      const [owner] = await tx
        .select({
          familyId: refreshTokens.familyId,
          userId: refreshTokens.userId,
        })
        .from(refreshTokens)
        .where(eq(refreshTokens.tokenHash, tokenHash));
      if (!owner) return 'INVALID' as const;
      // 잠금 순서 사용자 → 로그인 묶음 (ERD 5.8). 새 토큰의 회원 FK 확인이 잡을 잠금을 먼저 잡아, 회원 행을 잠근 탈퇴와 엇갈려 교착하지 않는다
      await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, owner.userId))
        .for('key share');
      const [family] = await tx
        .select({
          revokedAt: refreshFamilies.revokedAt,
          rememberMe: refreshFamilies.rememberMe,
        })
        .from(refreshFamilies)
        .where(eq(refreshFamilies.id, owner.familyId))
        .for('update');

      // 토큰 상태는 묶음을 잠근 **뒤에** 읽는다 → 같은 토큰으로 동시에 온 갱신이 둘 다 교체하지 못함
      const [token] = await tx
        .select({
          id: refreshTokens.id,
          userId: refreshTokens.userId,
          familyId: refreshTokens.familyId,
          tokenVersion: refreshTokens.tokenVersion,
          revoked: sql<boolean>`${refreshTokens.revokedAt} IS NOT NULL`,
          expired: sql<boolean>`${refreshTokens.expiresAt} <= now()`,
          used: sql<boolean>`${refreshTokens.usedAt} IS NOT NULL`,
          inGrace: sql<boolean>`coalesce(${refreshTokens.usedAt} > now() - make_interval(secs => ${REFRESH_GRACE_SECONDS}), false) AND ${refreshTokens.graceUsedAt} IS NULL`,
        })
        .from(refreshTokens)
        .where(eq(refreshTokens.tokenHash, tokenHash));
      if (
        !token ||
        !family ||
        family.revokedAt ||
        token.revoked ||
        token.expired
      ) {
        return 'INVALID' as const;
      }
      if (token.used) {
        if (token.inGrace) {
          await tx
            .update(refreshTokens)
            .set({ graceUsedAt: sql`now()` })
            .where(eq(refreshTokens.id, token.id));
          return 'ROTATED' as const;
        }
        await this.revokeFamily(tx, token.familyId); // 탈취로 봄
        return 'INVALID' as const;
      }

      const [user] = await tx
        .select({
          ...sessionColumns,
          status: users.status,
          deletedAt: users.deletedAt,
        })
        .from(users)
        .where(eq(users.id, token.userId));
      if (
        user?.status !== 'ACTIVE' ||
        user.deletedAt ||
        user.tokenVersion !== token.tokenVersion ||
        audienceOfRole(user.role) !== audience
      ) {
        await this.revokeFamily(tx, token.familyId);
        return 'INVALID' as const;
      }
      await tx
        .update(refreshTokens)
        .set({ usedAt: sql`now()` })
        .where(eq(refreshTokens.id, token.id));
      const refreshToken = await this.insertRefreshToken(
        tx,
        user,
        token.familyId,
        family.rememberMe,
      );
      return { user, refreshToken, rememberMe: family.rememberMe };
    });

    if (outcome === 'ROTATED') {
      throw new ApiError(
        HttpStatus.UNAUTHORIZED,
        'REFRESH_TOKEN_ROTATED',
        '다른 탭에서 방금 토큰을 갱신했습니다. 다시 시도하세요',
      );
    }
    if (outcome === 'INVALID') throw unauthorized(); // 폐기는 커밋된 뒤 응답
    return {
      accessToken: await this.signAccess(outcome.user),
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
      refreshToken: outcome.refreshToken,
      rememberMe: outcome.rememberMe,
    };
  }

  /** 현재 refresh 토큰의 로그인 묶음 전체를 폐기한다. 이미 쓴 토큰이어도 같은 묶음을 끊는다 */
  async logout(rawToken: string | undefined): Promise<void> {
    if (!rawToken) return;
    await this.db.transaction(async (tx) => {
      const [token] = await tx
        .select({ familyId: refreshTokens.familyId })
        .from(refreshTokens)
        .where(eq(refreshTokens.tokenHash, sha256Hex(rawToken)));
      if (!token) return;
      await tx
        .select({ id: refreshFamilies.id })
        .from(refreshFamilies)
        .where(eq(refreshFamilies.id, token.familyId))
        .for('update');
      await this.revokeFamily(tx, token.familyId);
    });
  }

  /**
   * 초대 수락 (docs/api.md 2장, ERD 5.3): 비밀번호를 정하면 INVITED → ACTIVE. 로그인은 따로 한다.
   * 토큰이 무효·만료·사용됨이거나 계정이 INVITED가 아니면 모두 같은 `400 TOKEN_INVALID`
   */
  async acceptInvite(
    input: { token: string; password: string },
    ip: string,
  ): Promise<void> {
    await this.rateLimit.consume(
      `ACCEPT_INVITE:IP:${this.keys.subjectHash(ip)}`,
      ACCEPT_INVITE_LIMIT.count,
      ACCEPT_INVITE_LIMIT.windowSeconds,
    );
    const accepted = await this.setPasswordByToken('INVITE', input);
    if (!accepted) {
      throw tokenInvalid(
        '초대 링크가 올바르지 않거나 만료되었습니다. 관리자에게 다시 요청하세요',
      );
    }
  }

  /**
   * 재설정 메일 요청 (ERD 5.3). 계정이 없거나 ACTIVE가 아니거나 1시간 3번을 넘어도 같은 응답이고 메일만 보내지 않는다.
   * 메일은 기다리지 않는다 → 발송 시간만큼 계정이 있을 때만 늦어지지 않게. 실패는 기록만 하고 사용자가 다시 요청한다(실패한 발송도 3번에 센다).
   * shortcut: 서버를 끄는 중에 보내던 메일은 사라질 수 있다. 사용자가 다시 요청하면 되고, 문제가 되면 종료 때 보내는 중인 메일을 기다린다
   */
  async requestPasswordReset(rawEmail: string, ip: string): Promise<void> {
    await this.consumePasswordResetLimit(ip);
    const email = normalizeEmail(rawEmail);
    const issued = await this.db.transaction(async (tx) => {
      // 같은 이메일로 동시에 와도 1시간 3번을 넘지 않게 계정 행을 잠그고 센다
      const [user] = await tx
        .select({ id: users.id, role: users.role })
        .from(users)
        .where(
          and(
            eq(users.email, email),
            eq(users.status, 'ACTIVE'),
            isNull(users.deletedAt),
          ),
        )
        .for('no key update');
      if (!user) return null;
      const [sent] = await tx
        .select({ n: count() })
        .from(userTokens)
        .where(
          and(
            eq(userTokens.userId, user.id),
            eq(userTokens.purpose, 'PASSWORD_RESET'),
            gt(userTokens.createdAt, sql`now() - interval '1 hour'`),
          ),
        );
      if ((sent?.n ?? 0) >= PASSWORD_RESET_MAILS_PER_HOUR) return null;
      return {
        token: await issueUserToken(tx, user.id, 'PASSWORD_RESET'),
        role: user.role,
      };
    });
    if (!issued) return;
    // 메일 링크는 역할에 맞는 재설정 화면으로 간다(고객 · 관리자 로그인이 나뉘어 있다, account-tokens passwordResetLink)
    this.mailer
      .send(passwordResetMail(this.appOrigin, email, issued.role, issued.token))
      .catch((error: unknown) =>
        this.logger.error(`재설정 메일 발송 실패: ${errorCode(error)}`),
      );
  }

  /**
   * 재설정 링크로 비밀번호를 바꾼다 (ERD 5.3·5.9). 로그인은 따로 한다.
   * 이 브라우저에는 새 tokenVersion으로 신뢰 기기 쿠키를 다시 준다 → 공격으로 로그인 실패 제한이 걸려 있어도 본인은 로그인된다 (ERD 5.8)
   */
  async resetPassword(
    input: { token: string; password: string },
    ip: string,
  ): Promise<Cookie> {
    await this.consumePasswordResetLimit(ip);
    const user = await this.setPasswordByToken('PASSWORD_RESET', input);
    if (!user) {
      throw tokenInvalid(
        '재설정 링크가 올바르지 않거나 만료되었습니다. 다시 요청하세요',
      );
    }
    return this.deviceCookie(user.email, user, null);
  }

  async me(userId: string) {
    const [user] = await this.db
      .select(meColumns)
      .from(users)
      .where(eq(users.id, userId));
    if (!user) throw unauthorized();
    return user;
  }

  /**
   * 이름·연락처만 바꾼다(필수라 비우지 않는다, 2차 QA 24). 계정 상태를 조건으로 건 한 문장이라 탈퇴·비활성화·강등과 동시에 오면
   * 그 변경이 끝나기를 기다렸다가 다시 판단해 401 (docs/api.md 0장 동시성)
   */
  async updateMe(
    actor: AuthUser,
    patch: {
      name?: string | undefined;
      phone?: string | undefined;
    },
  ) {
    const [user] = await this.db
      .update(users)
      .set(patch)
      .where(
        and(
          eq(users.id, actor.id),
          eq(users.status, 'ACTIVE'),
          isNull(users.deletedAt),
          eq(users.role, actor.role),
          eq(users.tokenVersion, actor.tokenVersion),
        ),
      )
      .returning(meColumns);
    if (!user) throw unauthorized();
    return user;
  }

  /**
   * 초대·재설정 토큰을 쓰고 비밀번호를 정한다. 토큰이 무효·만료·사용됨이거나 계정 상태가 맞지 않으면 null.
   * tokenVersion +1, 로그인 토큰과 쓰지 않은 초대·재설정 토큰을 모두 폐기한다 (ERD 5.9)
   */
  private async setPasswordByToken(
    purpose: 'INVITE' | 'PASSWORD_RESET',
    input: { token: string; password: string },
  ) {
    const passwordHash = await hashPassword(input.password); // 잠금을 쥐기 전에 (scrypt는 느림)
    return this.db.transaction(async (tx) => {
      const [token] = await tx
        .select({ id: userTokens.id, userId: userTokens.userId })
        .from(userTokens)
        .where(
          and(
            eq(userTokens.tokenHash, sha256Hex(input.token)),
            eq(userTokens.purpose, purpose),
          ),
        );
      if (!token) return null;
      // 사용자 → 토큰 순서로 잠근다 (비활성화·재초대와 같은 순서) → 동시에 오면 차례로 처리
      const [user] = await tx
        .select({ status: users.status, deletedAt: users.deletedAt })
        .from(users)
        .where(eq(users.id, token.userId))
        .for('no key update');
      const from = purpose === 'INVITE' ? 'INVITED' : 'ACTIVE';
      if (user?.status !== from || user.deletedAt) return null;
      const [used] = await tx
        .update(userTokens)
        .set({ usedAt: sql`now()` })
        .where(
          and(
            eq(userTokens.id, token.id),
            isNull(userTokens.usedAt),
            isNull(userTokens.revokedAt),
            gt(userTokens.expiresAt, sql`now()`),
          ),
        )
        .returning({ id: userTokens.id });
      if (!used) return null;
      const [updated] = await tx
        .update(users)
        .set({
          passwordHash,
          status: 'ACTIVE',
          tokenVersion: sql`${users.tokenVersion} + 1`,
        })
        .where(eq(users.id, token.userId))
        .returning({
          email: users.email,
          publicId: users.publicId,
          tokenVersion: users.tokenVersion,
        });
      await revokeSessions(tx, token.userId);
      await revokeUserTokens(tx, token.userId);
      return updated ?? null;
    });
  }

  /** 재설정은 요청·변경을 합쳐 IP당 1시간 10회 (api.md 0장 호출 제한) */
  private consumePasswordResetLimit(ip: string): Promise<void> {
    return this.rateLimit.consume(
      `PASSWORD_RESET:IP:${this.keys.subjectHash(ip)}`,
      PASSWORD_RESET_LIMIT.count,
      PASSWORD_RESET_LIMIT.windowSeconds,
    );
  }

  /** 로그인 1번 = 묶음 1개 + refresh 토큰 1개 + access token */
  private async startSession(
    user: SessionUser,
    rememberMe: boolean,
  ): Promise<SessionResult> {
    const refreshToken = await this.db.transaction(async (tx) => {
      const familyId = uuidv7();
      await tx
        .insert(refreshFamilies)
        .values({ id: familyId, userId: user.id, rememberMe });
      return this.insertRefreshToken(tx, user, familyId, rememberMe);
    });
    return {
      accessToken: await this.signAccess(user),
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
      refreshToken,
      rememberMe,
      user: {
        publicId: user.publicId,
        email: user.email,
        role: user.role,
        name: user.name,
      },
    };
  }

  private async insertRefreshToken(
    tx: Tx,
    user: { id: string; tokenVersion: number },
    familyId: string,
    rememberMe: boolean,
  ): Promise<string> {
    const raw = randomToken();
    await tx.insert(refreshTokens).values({
      id: uuidv7(),
      userId: user.id,
      familyId,
      tokenVersion: user.tokenVersion,
      tokenHash: sha256Hex(raw),
      // 로그인 유지는 갱신마다 14일 연장. 아니면 로그인(묶음 생성) + 1일로 고정해 열어 둔 탭이 갱신해도 늘지 않는다
      expiresAt: rememberMe
        ? sql`now() + make_interval(secs => ${REFRESH_TOKEN_TTL_SECONDS})`
        : sql`(SELECT ${refreshFamilies.createdAt} FROM ${refreshFamilies} WHERE ${refreshFamilies.id} = ${familyId}) + make_interval(secs => ${SESSION_REFRESH_TTL_SECONDS})`,
    });
    return raw;
  }

  private async revokeFamily(tx: Tx, familyId: string): Promise<void> {
    await tx
      .update(refreshFamilies)
      .set({ revokedAt: sql`now()` })
      .where(
        and(
          eq(refreshFamilies.id, familyId),
          isNull(refreshFamilies.revokedAt),
        ),
      );
    await tx
      .update(refreshTokens)
      .set({ revokedAt: sql`now()` })
      .where(
        and(
          eq(refreshTokens.familyId, familyId),
          isNull(refreshTokens.revokedAt),
        ),
      );
  }

  private signAccess(user: { publicId: string; tokenVersion: number }) {
    const payload: AccessTokenPayload = {
      sub: user.publicId,
      tv: user.tokenVersion,
    };
    return this.jwt.signAsync(payload);
  }

  /** 신뢰 기기 쿠키 이름: 계정(이메일)마다 따로 */
  deviceCookieName(email: string): string {
    return (
      TRUSTED_DEVICE_COOKIE_PREFIX + this.keys.subjectHash(email).slice(0, 16)
    );
  }

  /** 쿠키가 이 계정의 현재 tokenVersion으로 서명됐으면 기기 id, 아니면 null */
  private trustedDeviceId(
    value: string | undefined,
    user: { publicId: string; tokenVersion: number },
  ): string | null {
    const [deviceId, tv, signature] = value?.split('.') ?? [];
    if (!deviceId || !signature || Number(tv) !== user.tokenVersion)
      return null;
    const expected = this.keys.deviceSignature(
      deviceId,
      user.publicId,
      user.tokenVersion,
    );
    return safeEqual(signature, expected) ? deviceId : null;
  }

  /** 로그인에 성공한 브라우저에 주는 신뢰 기기 쿠키. 이미 신뢰 기기면 같은 기기 id를 다시 서명 */
  private deviceCookie(
    email: string,
    user: { publicId: string; tokenVersion: number },
    deviceId: string | null,
  ): Cookie {
    const id = deviceId ?? randomBytes(16).toString('base64url');
    const signature = this.keys.deviceSignature(
      id,
      user.publicId,
      user.tokenVersion,
    );
    return {
      name: this.deviceCookieName(email),
      value: `${id}.${user.tokenVersion}.${signature}`,
    };
  }
}
