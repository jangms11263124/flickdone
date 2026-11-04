import {
  applyDecorators,
  createParamDecorator,
  HttpStatus,
  Inject,
  Injectable,
  SetMetadata,
  UseGuards,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { and, eq, isNull } from 'drizzle-orm';
import type { Request } from 'express';
import { z } from 'zod';
import { ApiError } from '../common/api-error';
import type { Tx } from '../common/idempotency.service';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { serviceClients, users } from '../db/schema';
import { sha256Hex } from './auth-crypto';

export type Role = 'CUSTOMER' | 'OPERATOR' | 'ADMIN';
export type AuthUser = {
  id: string; // 내부 id (응답에 내보내지 않음)
  publicId: string;
  role: Role;
  tokenVersion: number;
};
export type ServiceScope =
  | 'PRODUCTION_READ'
  | 'PRODUCTION_EVENT_WRITE'
  | 'SHIPMENT_WRITE'
  | 'GPU_WORKER';
export type ServiceClient = {
  id: string;
  publicId: string;
  scopes: ServiceScope[];
};
type AuthedRequest = Request & {
  user?: AuthUser;
  serviceClient?: ServiceClient;
};

/** 외부 시스템 토큰은 이 접두사로 시작한다 (사용자 access token은 JWT라 `eyJ`로 시작) */
export const SERVICE_TOKEN_PREFIX = 'svc_';

const payloadSchema = z.object({ sub: z.string(), tv: z.int() });

function bearer(req: Request): string | null {
  const header = req.headers.authorization;
  return header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : null;
}
function unauthorized(): ApiError {
  return new ApiError(
    HttpStatus.UNAUTHORIZED,
    'UNAUTHORIZED',
    '다시 로그인하세요',
  );
}
function forbidden(): ApiError {
  return new ApiError(HttpStatus.FORBIDDEN, 'FORBIDDEN', '권한이 없습니다');
}

/**
 * 사용자 access token 확인 (docs/api.md 0장 인증). JWT를 검증하고, 요청마다 사용자의
 * status·deleted_at·token_version을 DB에서 다시 확인한다 → 비활성·강등·탈퇴가 바로 반영.
 * 가드뿐 아니라 다른 모듈(주문 등)이 같은 판단을 쓰도록 따로 둔다.
 * shortcut: 설계서의 "짧은 캐시"는 아직 없음(요청마다 PK 조회 1번). 부하가 보이면 수 초 캐시 추가
 */
@Injectable()
export class AccessTokenAuthenticator {
  constructor(
    private readonly jwt: JwtService,
    @Inject(DRIZZLE) private readonly db: Db,
  ) {}

  async authenticate(req: Request): Promise<AuthUser> {
    const token = bearer(req);
    if (!token) {
      throw new ApiError(
        HttpStatus.UNAUTHORIZED,
        'LOGIN_REQUIRED',
        '로그인이 필요합니다',
      );
    }
    const payload = await this.jwt
      .verifyAsync<object>(token)
      .then((p) => payloadSchema.safeParse(p))
      .catch(() => null);
    if (!payload?.success) throw unauthorized();

    const [user] = await this.db
      .select({
        id: users.id,
        publicId: users.publicId,
        role: users.role,
        status: users.status,
        tokenVersion: users.tokenVersion,
        deletedAt: users.deletedAt,
      })
      .from(users)
      .where(eq(users.publicId, payload.data.sub));
    if (
      user?.status !== 'ACTIVE' ||
      user.deletedAt ||
      user.tokenVersion !== payload.data.tv
    ) {
      throw unauthorized();
    }
    return {
      id: user.id,
      publicId: user.publicId,
      role: user.role,
      tokenVersion: user.tokenVersion,
    };
  }
}

type ActorAccount = Pick<
  typeof users.$inferSelect,
  'role' | 'status' | 'tokenVersion' | 'deletedAt'
>;

/** 멱등성 재생 전 조회와 쓰기 잠금 후 재검사에 같은 계정 기준을 사용한다. */
export function assertActiveActor<T extends ActorAccount>(
  account: T | undefined,
  actor: Pick<AuthUser, 'role' | 'tokenVersion'>,
  message = '인증이 필요합니다',
): asserts account is T {
  if (
    account?.status !== 'ACTIVE' ||
    account.deletedAt ||
    account.role !== actor.role ||
    account.tokenVersion !== actor.tokenVersion
  ) {
    throw new ApiError(HttpStatus.UNAUTHORIZED, 'UNAUTHORIZED', message);
  }
}

/**
 * 쓰기 트랜잭션의 첫 단계: 요청자 행을 공유 잠금으로 잡고, 가드 통과 뒤 비활성·탈퇴·강등·토큰 무효화가 있었으면 401
 * (docs/api.md 0장 동시성). 잠금을 쥔 동안에는 계정 변경이 끝나기를 기다리게 된다
 */
export async function lockActor(
  tx: Tx,
  user: Pick<AuthUser, 'id' | 'role' | 'tokenVersion'>,
  message = '다시 로그인하세요',
): Promise<void> {
  const [row] = await tx
    .select({
      role: users.role,
      status: users.status,
      tokenVersion: users.tokenVersion,
      deletedAt: users.deletedAt,
    })
    .from(users)
    .where(eq(users.id, user.id))
    .for('share');
  assertActiveActor(row, user, message);
}

/** 로그인 확인. 통과하면 `@CurrentUser()`로 사용자를 받는다 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly authenticator: AccessTokenAuthenticator) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    req.user ??= await this.authenticator.authenticate(req); // 같은 요청에서 두 번 돌면 다시 조회하지 않음
    return true;
  }
}

const ROLES = 'orinu:roles';

/** 역할 검사 (F4-04). AuthGuard 뒤에서 돌고, 허용 역할이 아니면 `403 FORBIDDEN` */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const roles = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES, [
      context.getHandler(),
      context.getClass(),
    ]);
    const user = context.switchToHttp().getRequest<AuthedRequest>().user;
    if (!user) throw unauthorized();
    // 역할을 정하지 않았으면 막는다 (fail-closed) → RolesGuard만 붙이고 RequireRoles를 빠뜨려도 열리지 않음
    if (!roles?.length || !roles.includes(user.role)) throw forbidden();
    return true;
  }
}

/**
 * 로그인 + 역할 검사: `@RequireRoles('OPERATOR', 'ADMIN')`.
 * 역할 없이 로그인만 필요하면 `@UseGuards(AuthGuard)`.
 * 클래스·핸들러 중 **한 곳에만** 쓴다 (둘 다 쓰면 핸들러 값이 클래스 값을 덮어씀).
 * 사용자·외부 시스템을 모두 받는 API는 이 데코레이터 대신 서비스에서 둘을 구분한다.
 */
export const RequireRoles = (...roles: Role[]) =>
  applyDecorators(SetMetadata(ROLES, roles), UseGuards(AuthGuard, RolesGuard));

/**
 * 외부 시스템(MES) 서비스 토큰 확인 (docs/api.md 0장 인증, ERD 7장).
 * DB에는 토큰 해시만 있고, 폐기(`revoked_at`)된 토큰은 거부한다.
 */
@Injectable()
export class ServiceTokenAuthenticator {
  constructor(@Inject(DRIZZLE) private readonly db: Db) {}

  async authenticate(req: Request): Promise<ServiceClient> {
    const token = bearer(req);
    if (!token?.startsWith(SERVICE_TOKEN_PREFIX)) throw unauthorized();
    const [client] = await this.db
      .select({
        id: serviceClients.id,
        publicId: serviceClients.publicId,
        scopes: serviceClients.scopes,
      })
      .from(serviceClients)
      .where(
        and(
          eq(serviceClients.tokenHash, sha256Hex(token)),
          isNull(serviceClients.revokedAt),
        ),
      );
    if (!client) throw unauthorized();
    return client;
  }
}

const SCOPES = 'orinu:scopes';

@Injectable()
export class ServiceScopeGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly authenticator: ServiceTokenAuthenticator,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const client = (req.serviceClient ??=
      await this.authenticator.authenticate(req));
    const required = this.reflector.getAllAndOverride<
      ServiceScope[] | undefined
    >(SCOPES, [context.getHandler(), context.getClass()]);
    // 범위를 하나도 정하지 않았으면 막는다 (fail-closed) → 가드만 붙이고 범위를 빠뜨려도 열리지 않음
    if (
      !required?.length ||
      !required.every((scope) => client.scopes.includes(scope))
    ) {
      throw forbidden();
    }
    return true;
  }
}

/**
 * 외부 시스템 전용 API: `@RequireScopes('PRODUCTION_READ')`. 필요한 범위가 모두 있어야 통과.
 * 클래스·핸들러 중 한 곳에만 쓴다. 범위 없이 쓰면 모두 403
 */
export const RequireScopes = (...scopes: ServiceScope[]) =>
  applyDecorators(SetMetadata(SCOPES, scopes), UseGuards(ServiceScopeGuard));

/** AuthGuard를 지난 요청의 사용자: `@CurrentUser() user: AuthUser` */
export const CurrentUser = createParamDecorator(
  (_: unknown, context: ExecutionContext): AuthUser => {
    const user = context.switchToHttp().getRequest<AuthedRequest>().user;
    if (!user) throw unauthorized(); // AuthGuard 없이 쓰면 여기서 막힘
    return user;
  },
);

/** ServiceScopeGuard를 지난 요청의 외부 시스템 */
export const CurrentServiceClient = createParamDecorator(
  (_: unknown, context: ExecutionContext): ServiceClient => {
    const client = context
      .switchToHttp()
      .getRequest<AuthedRequest>().serviceClient;
    if (!client) throw unauthorized();
    return client;
  },
);
