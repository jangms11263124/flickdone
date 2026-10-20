import {
  createParamDecorator,
  HttpStatus,
  Inject,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { eq } from 'drizzle-orm';
import type { Request } from 'express';
import { z } from 'zod';
import { ApiError } from '../common/api-error';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { users } from '../db/schema';

export type AuthUser = {
  id: string; // 내부 id (응답에 내보내지 않음)
  publicId: string;
  role: 'CUSTOMER' | 'OPERATOR' | 'ADMIN';
  tokenVersion: number;
};
type AuthedRequest = Request & { user?: AuthUser };

const payloadSchema = z.object({ sub: z.string(), tv: z.int() });

/**
 * 로그인 확인 (docs/api.md 0장 인증). access token을 검증하고, 요청마다 사용자의
 * status·deleted_at·token_version을 DB에서 다시 확인한다 → 비활성·강등·탈퇴가 바로 반영.
 * 역할 검사는 S15P31D110-28.
 * shortcut: 설계서의 "짧은 캐시"는 아직 없음(요청마다 PK 조회 1번). 부하가 보이면 수 초 캐시 추가
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    @Inject(DRIZZLE) private readonly db: Db,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
      throw new ApiError(
        HttpStatus.UNAUTHORIZED,
        'LOGIN_REQUIRED',
        '로그인이 필요합니다',
      );
    }
    const payload = await this.jwt
      .verifyAsync<object>(header.slice('Bearer '.length))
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
      !user ||
      user.status !== 'ACTIVE' ||
      user.deletedAt ||
      user.tokenVersion !== payload.data.tv
    ) {
      throw unauthorized();
    }
    req.user = {
      id: user.id,
      publicId: user.publicId,
      role: user.role,
      tokenVersion: user.tokenVersion,
    };
    return true;
  }
}

function unauthorized(): ApiError {
  return new ApiError(
    HttpStatus.UNAUTHORIZED,
    'UNAUTHORIZED',
    '다시 로그인하세요',
  );
}

/** AuthGuard를 지난 요청의 사용자: `@CurrentUser() user: AuthUser` */
export const CurrentUser = createParamDecorator(
  (_: unknown, context: ExecutionContext): AuthUser => {
    const user = context.switchToHttp().getRequest<AuthedRequest>().user;
    if (!user) throw unauthorized(); // AuthGuard 없이 쓰면 여기서 막힘
    return user;
  },
);
