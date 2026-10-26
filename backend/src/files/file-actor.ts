import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { eq, type SQL } from 'drizzle-orm';
import type { Request } from 'express';
import {
  AccessTokenAuthenticator,
  lockActor,
  type Role,
} from '../auth/auth.guard';
import { assertCsrfHeader } from '../auth/csrf.guard';
import {
  guestSessionRequired,
  lockGuestSession,
  touchGuestSession,
} from '../auth/guest-session';
import { ApiError } from '../common/api-error';
import type { Tx } from '../common/idempotency.service';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { uploadedFiles } from '../db/schema';

export type FileActor =
  | { kind: 'USER'; id: string; role: Role; tokenVersion: number }
  | { kind: 'GUEST'; id: string };

/** 파일 API의 요청 주체 (docs/api.md 0장 요청 주체, 2장 비회원 세션) */
@Injectable()
export class FileActors {
  constructor(
    private readonly accessToken: AccessTokenAuthenticator,
    @Inject(DRIZZLE) private readonly db: Db,
  ) {}

  /** Authorization이 있으면 회원으로만 판단하고(실패해도 쿠키로 넘어가지 않음), 없으면 비회원 세션 쿠키 */
  async resolve(request: Request): Promise<FileActor> {
    if (request.headers.authorization !== undefined) {
      const user = await this.accessToken.authenticate(request);
      return {
        kind: 'USER',
        id: user.id,
        role: user.role,
        tokenVersion: user.tokenVersion,
      };
    }
    assertCsrfHeader(request);
    const session = await touchGuestSession(this.db, request);
    if (!session) throw guestSessionRequired();
    return { kind: 'GUEST', id: session };
  }

  /** 업로드·완료·재분석처럼 고객(회원·비회원)만 하는 요청 */
  async customer(request: Request): Promise<FileActor> {
    const actor = await this.resolve(request);
    if (isStaff(actor))
      throw new ApiError(
        HttpStatus.FORBIDDEN,
        'FORBIDDEN',
        '고객만 요청할 수 있습니다',
      );
    return actor;
  }
}

/** 쓰기 트랜잭션의 첫 단계: 주체 행 잠금 (ERD 1.5 잠금 순서). 비회원 상한 검사는 세션 행 배타 잠금 */
export async function lockFileActor(
  tx: Tx,
  actor: FileActor,
  exclusive = false,
): Promise<void> {
  if (actor.kind === 'USER') return lockActor(tx, actor);
  if (!(await lockGuestSession(tx, actor.id, exclusive)))
    throw guestSessionRequired();
}

/** 운영자·관리자 */
export function isStaff(actor: FileActor): boolean {
  return actor.kind === 'USER' && actor.role !== 'CUSTOMER';
}

/** 소유 조건: 회원은 owner_id, 비회원은 guest_session_id (남의 것은 404) */
export function ownedBy(actor: FileActor): SQL {
  return actor.kind === 'USER'
    ? eq(uploadedFiles.ownerId, actor.id)
    : eq(uploadedFiles.guestSessionId, actor.id);
}

/** 조회 범위: 운영자·관리자는 모든 파일, 고객은 자기 파일 */
export function visibleTo(actor: FileActor): SQL | undefined {
  return isStaff(actor) ? undefined : ownedBy(actor);
}
