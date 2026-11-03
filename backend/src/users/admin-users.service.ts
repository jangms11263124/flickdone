import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, asc, count, desc, eq, isNull, sql } from 'drizzle-orm';
import type { z } from 'zod';
import {
  inviteMail,
  issueUserToken,
  revokeSessions,
  revokeUserTokens,
} from '../auth/account-tokens';
import { publicId } from '../auth/auth-crypto';
import type { AuthUser } from '../auth/auth.guard';
import { ApiError } from '../common/api-error';
import type { Tx } from '../common/idempotency.service';
import { uuidv7 } from '../common/uuid';
import type { Env } from '../config/env';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { users } from '../db/schema';
import { errorCode, Mailer } from '../mail/mailer';
import type {
  inviteBodySchema,
  updateUserBodySchema,
  userListQuerySchema,
} from './admin-users.schema';

type UserRow = typeof users.$inferSelect;

const userColumns = {
  id: users.id,
  publicId: users.publicId,
  email: users.email,
  name: users.name,
  role: users.role,
  status: users.status,
  createdAt: users.createdAt,
};

function toResponse(u: Pick<UserRow, keyof typeof userColumns>) {
  return {
    publicId: u.publicId,
    email: u.email,
    name: u.name,
    role: u.role,
    status: u.status,
    createdAt: u.createdAt.toISOString(),
  };
}

const fail = (status: HttpStatus, code: string, message: string) =>
  new ApiError(status, code, message);

/**
 * 사용자 관리 요청의 첫 단계: 활성 관리자 행 전체를 id 순서로 잠그고, 요청자가 그 안에 그대로 있는지 확인한다
 * (ERD 5.9·5.10, lockActor 대신). 두 관리자가 서로를 동시에 바꾸면 뒤 요청은 여기서 401
 */
async function lockAdmins(tx: Tx, actor: AuthUser): Promise<void> {
  const admins = await tx
    .select({ id: users.id, tokenVersion: users.tokenVersion })
    .from(users)
    .where(
      and(
        eq(users.role, 'ADMIN'),
        eq(users.status, 'ACTIVE'),
        isNull(users.deletedAt),
      ),
    )
    .orderBy(asc(users.id))
    .for('no key update');
  const me = admins.find((a) => a.id === actor.id);
  if (me?.tokenVersion !== actor.tokenVersion) {
    throw fail(HttpStatus.UNAUTHORIZED, 'UNAUTHORIZED', '다시 로그인하세요');
  }
}

/** 대상 사용자 행을 잠근다. 없거나 탈퇴한 계정은 404 */
async function lockTarget(tx: Tx, userId: string) {
  const [target] = await tx
    .select({ ...userColumns, passwordHash: users.passwordHash })
    .from(users)
    .where(and(eq(users.publicId, userId), isNull(users.deletedAt)))
    .for('no key update');
  if (!target)
    throw fail(HttpStatus.NOT_FOUND, 'NOT_FOUND', '찾을 수 없습니다');
  return target;
}

/** 요청한 상태로 바꿀 때의 다음 상태 (ERD 5.9). INVITED는 초대 수락으로만 ACTIVE가 된다 */
function nextStatus(
  target: Pick<UserRow, 'status' | 'passwordHash'>,
  wanted: 'ACTIVE' | 'DISABLED' | undefined,
): UserRow['status'] {
  if (!wanted || wanted === target.status) return target.status;
  if (wanted === 'DISABLED') return 'DISABLED';
  if (target.status === 'INVITED') {
    throw fail(
      HttpStatus.CONFLICT,
      'INVALID_STATUS_TRANSITION',
      '초대 수락 전 계정은 활성화할 수 없습니다',
    );
  }
  return target.passwordHash ? 'ACTIVE' : 'INVITED'; // 재활성화. 비밀번호 없는 초대 계정은 재초대
}

/** 사용자 목록·운영자 초대·역할·상태 변경 (docs/api.md 9장, docs/erd.md 5.3·5.9) */
@Injectable()
export class AdminUsersService {
  private readonly logger = new Logger(AdminUsersService.name);
  private readonly appOrigin: string;

  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly mailer: Mailer,
    config: ConfigService<Env, true>,
  ) {
    this.appOrigin = config.get('APP_ORIGIN', { infer: true });
  }

  /** 탈퇴 계정은 빼고 최신순 */
  async list(q: z.infer<typeof userListQuerySchema>) {
    const where = and(
      isNull(users.deletedAt),
      q.role ? eq(users.role, q.role) : undefined,
      q.status ? eq(users.status, q.status) : undefined,
    );
    const [rows, [total]] = await Promise.all([
      this.db
        .select(userColumns)
        .from(users)
        .where(where)
        .orderBy(desc(users.createdAt), desc(users.id))
        .limit(q.size)
        .offset((q.page - 1) * q.size),
      this.db.select({ n: count() }).from(users).where(where),
    ]);
    return {
      items: rows.map(toResponse),
      page: q.page,
      size: q.size,
      total: total?.n ?? 0,
    };
  }

  /** INVITED 계정을 만들고 커밋한 뒤 초대 메일을 보낸다 */
  async invite(actor: AuthUser, body: z.infer<typeof inviteBodySchema>) {
    const { user, token } = await this.db.transaction(async (tx) => {
      await lockAdmins(tx, actor);
      const [user] = await tx
        .insert(users)
        .values({
          id: uuidv7(),
          publicId: publicId('usr'),
          email: body.email,
          name: body.name ?? null,
          role: body.role,
          status: 'INVITED',
        })
        .onConflictDoNothing({ target: users.email })
        .returning(userColumns);
      if (!user) {
        throw fail(
          HttpStatus.CONFLICT,
          'EMAIL_ALREADY_EXISTS',
          '이미 가입된 이메일입니다',
        );
      }
      return { user, token: await issueUserToken(tx, user.id, 'INVITE') };
    });
    await this.sendInvite(user.email, token);
    return toResponse(user);
  }

  /** INVITED일 때만. 이전 링크를 폐기하고 새 링크를 보낸다 */
  async reinvite(actor: AuthUser, userId: string): Promise<void> {
    const { email, token } = await this.db.transaction(async (tx) => {
      await lockAdmins(tx, actor);
      const target = await lockTarget(tx, userId);
      if (target.status !== 'INVITED') {
        throw fail(
          HttpStatus.CONFLICT,
          'INVALID_STATUS_TRANSITION',
          '초대 수락 전 계정만 다시 초대할 수 있습니다',
        );
      }
      return {
        email: target.email,
        token: await issueUserToken(tx, target.id, 'INVITE'),
      };
    });
    await this.sendInvite(email, token);
  }

  /**
   * 역할(OPERATOR ↔ ADMIN)·상태 변경. 바뀌면 tokenVersion +1과 토큰 전체 폐기 → 다음 요청부터 반영.
   * 자기 자신은 바꿀 수 없다 → 요청자가 활성 관리자이므로 활성 관리자는 항상 1명 이상 남는다
   */
  async update(
    actor: AuthUser,
    userId: string,
    body: z.infer<typeof updateUserBodySchema>,
  ) {
    return this.db.transaction(async (tx) => {
      await lockAdmins(tx, actor);
      const target = await lockTarget(tx, userId);
      if (target.id === actor.id) {
        throw fail(
          HttpStatus.CONFLICT,
          'LAST_ADMIN',
          '자기 자신의 역할·상태는 바꿀 수 없습니다',
        );
      }
      const role = body.role ?? target.role;
      if (
        role !== target.role &&
        (role === 'CUSTOMER' || target.role === 'CUSTOMER')
      ) {
        throw fail(
          HttpStatus.CONFLICT,
          'ROLE_CHANGE_NOT_ALLOWED',
          '고객과 직원 사이에는 역할을 바꿀 수 없습니다',
        );
      }
      const status = nextStatus(target, body.status);
      if (role === target.role && status === target.status) {
        return toResponse(target);
      }
      await tx
        .update(users)
        .set({ role, status, tokenVersion: sql`${users.tokenVersion} + 1` })
        .where(eq(users.id, target.id));
      await revokeSessions(tx, target.id);
      // 수락 전 계정의 역할만 바꿀 때는 초대 링크를 그대로 둔다 (ERD 5.9)
      if (!(target.status === 'INVITED' && status === 'INVITED')) {
        await revokeUserTokens(tx, target.id);
      }
      return toResponse({ ...target, role, status });
    });
  }

  /** 발송 실패는 응답을 바꾸지 않는다. 관리자가 재초대한다 (ERD 5.3) */
  private async sendInvite(email: string, token: string): Promise<void> {
    try {
      await this.mailer.send(inviteMail(this.appOrigin, email, token));
    } catch (error) {
      this.logger.error(
        `초대 메일 발송 실패: ${errorCode(error)}`, // 오류 문장에 받는 주소가 섞일 수 있어 코드만
      );
    }
  }
}
