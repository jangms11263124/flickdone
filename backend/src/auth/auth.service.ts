import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { ApiError } from '../common/api-error';
import type { Tx } from '../common/idempotency.service';
import { uuidv7 } from '../common/uuid';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import {
  refreshFamilies,
  refreshTokens,
  userTokens,
  users,
} from '../db/schema';
import { revokeUserTokens } from './account-tokens';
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
  REFRESH_GRACE_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
  SIGNUP_LIMIT,
  TRUSTED_DEVICE_COOKIE_PREFIX,
} from './auth.constants';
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

const invalidCredentials = () =>
  new ApiError(
    HttpStatus.UNAUTHORIZED,
    'INVALID_CREDENTIALS',
    '이메일 또는 비밀번호가 올바르지 않습니다',
  );
const unauthorized = () =>
  new ApiError(HttpStatus.UNAUTHORIZED, 'UNAUTHORIZED', '다시 로그인하세요');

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

/** 가입·로그인·토큰 갱신·로그아웃 (docs/api.md 2장, docs/erd.md 5장) */
@Injectable()
export class AuthService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly jwt: JwtService,
    private readonly keys: AuthKeys,
    private readonly rateLimit: RateLimitService,
    private readonly throttle: LoginThrottleService,
  ) {}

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
    const [user] = await this.db
      .insert(users)
      .values({
        id: uuidv7(),
        publicId: publicId('usr'),
        email,
        passwordHash: await hashPassword(input.password),
        name: input.name ?? null,
        phone: input.phone ?? null,
        role: 'CUSTOMER',
        status: 'ACTIVE',
      })
      .onConflictDoNothing({ target: users.email })
      .returning(sessionColumns);
    if (!user) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'EMAIL_ALREADY_EXISTS',
        '이미 가입된 이메일입니다',
      );
    }
    const session = await this.startSession(user);
    return { ...session, device: this.deviceCookie(email, user, null) };
  }

  /**
   * ACTIVE 계정만 로그인된다. 실패 이유와 계정 존재 여부는 응답에 드러내지 않는다 (ERD 5.4).
   * 실패 제한은 비밀번호 확인 전에 센다 (ERD 5.5).
   */
  async login(
    input: { email: string; password: string },
    ip: string,
    cookies: Record<string, string>,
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
    const user: SessionUser = {
      id: found.id,
      publicId: found.publicId,
      email: found.email,
      role: found.role,
      name: found.name,
      tokenVersion: found.tokenVersion,
    };
    const session = await this.startSession(user);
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
   */
  async refresh(
    rawToken: string | undefined,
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
        .select({ revokedAt: refreshFamilies.revokedAt })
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
        user.tokenVersion !== token.tokenVersion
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
      );
      return { user, refreshToken };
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
    const passwordHash = await hashPassword(input.password); // 잠금을 쥐기 전에 (scrypt는 느림)
    const accepted = await this.db.transaction(async (tx) => {
      const [token] = await tx
        .select({ id: userTokens.id, userId: userTokens.userId })
        .from(userTokens)
        .where(
          and(
            eq(userTokens.tokenHash, sha256Hex(input.token)),
            eq(userTokens.purpose, 'INVITE'),
          ),
        );
      if (!token) return false;
      // 사용자 → 토큰 순서로 잠근다 (비활성화·재초대와 같은 순서) → 동시에 오면 차례로 처리
      const [user] = await tx
        .select({ status: users.status, deletedAt: users.deletedAt })
        .from(users)
        .where(eq(users.id, token.userId))
        .for('no key update');
      if (user?.status !== 'INVITED' || user.deletedAt) return false;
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
      if (!used) return false;
      await tx
        .update(users)
        .set({
          passwordHash,
          status: 'ACTIVE',
          tokenVersion: sql`${users.tokenVersion} + 1`,
        })
        .where(eq(users.id, token.userId));
      await revokeUserTokens(tx, token.userId);
      return true;
    });
    if (!accepted) {
      throw new ApiError(
        HttpStatus.BAD_REQUEST,
        'TOKEN_INVALID',
        '초대 링크가 올바르지 않거나 만료되었습니다. 관리자에게 다시 요청하세요',
      );
    }
  }

  async me(userId: string) {
    const [user] = await this.db
      .select({
        publicId: users.publicId,
        email: users.email,
        role: users.role,
        name: users.name,
        phone: users.phone,
      })
      .from(users)
      .where(eq(users.id, userId));
    if (!user) throw unauthorized();
    return user;
  }

  /** 로그인 1번 = 묶음 1개 + refresh 토큰 1개 + access token */
  private async startSession(user: SessionUser): Promise<SessionResult> {
    const refreshToken = await this.db.transaction(async (tx) => {
      const familyId = uuidv7();
      await tx
        .insert(refreshFamilies)
        .values({ id: familyId, userId: user.id });
      return this.insertRefreshToken(tx, user, familyId);
    });
    return {
      accessToken: await this.signAccess(user),
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
      refreshToken,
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
  ): Promise<string> {
    const raw = randomToken();
    await tx.insert(refreshTokens).values({
      id: uuidv7(),
      userId: user.id,
      familyId,
      tokenVersion: user.tokenVersion,
      tokenHash: sha256Hex(raw),
      expiresAt: sql`now() + make_interval(secs => ${REFRESH_TOKEN_TTL_SECONDS})`,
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
