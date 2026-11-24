import { createHash, randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, eq, sql, type ExtractTablesWithRelations } from 'drizzle-orm';
import type { NodePgQueryResultHKT } from 'drizzle-orm/node-postgres';
import type { PgTransaction } from 'drizzle-orm/pg-core';
import { DRIZZLE, type Db, type Schema } from '../db/drizzle.module';
import { idempotencyKeys } from '../db/schema';
import { ApiError, toErrorResponse } from './api-error';

/** db.transaction() 콜백이 받는 트랜잭션. Db의 transaction 인자와 같은 타입을 이름으로 적는다 */
export type Tx = PgTransaction<
  NodePgQueryResultHKT,
  Schema,
  ExtractTablesWithRelations<Schema>
>;
export type IdempotencyScope = {
  type: 'USER' | 'GUEST' | 'SERVICE';
  id: string;
};
export type IdempotentRequest = {
  scope: IdempotencyScope;
  key: string | undefined; // Idempotency-Key 헤더
  required: boolean; // 필수(POST /orders, MES 상태 변경) / 권장(finalize, revisions)
  method: string;
  path: string;
  body: unknown; // 검증 전 원본 본문 (해시에 씀)
};
export type IdempotentResponse = {
  status: number;
  body: unknown;
  replayed: boolean; // true면 `Idempotent-Replayed: true` 헤더를 붙인다
};

const LOCK_SECONDS = 60; // IN_PROGRESS 점유. 업무 트랜잭션 제한보다 길어야 함
const TX_TIMEOUT = '30s'; // 업무 트랜잭션의 문장 하나·문장 사이 대기 상한 (PostgreSQL 15)
const KEEP_HOURS = 24;
const MAX_KEY_LENGTH = 128;

/** 보관이 끝난 키 (정리·덮어쓰기 대상). 처리 중인 키는 보관 기한이 지났어도 점유 기한까지 두어 업무 도중 지우거나 넘겨주지 않는다 */
const retentionOver = sql<boolean>`(${idempotencyKeys.expiresAt} <= now() AND (${idempotencyKeys.status} = 'COMPLETED' OR ${idempotencyKeys.lockedUntil} <= now()))`;

/**
 * 멱등성 키 (docs/erd.md 7.3).
 * 키를 IN_PROGRESS로 먼저 넣고(별도 커밋), 업무 트랜잭션 안에서 owner_token 조건으로 응답을 저장한다.
 * 저장하는 응답은 2xx와 형식 오류(`ApiError.replayable`)뿐이고, 그 밖의 실패는 키를 놓아 준다.
 *
 * 사용: `const r = await idem.execute(req, (tx) => 업무(tx))` → `res.status(r.status)`, `r.replayed`면 헤더 추가
 * - 인증·소유 확인(남의 것은 404)은 execute 전에, 요청 검증(`parseBody`)은 업무 함수 안에서 한다 (api.md 0장 처리 순서)
 * - 업무 함수는 2xx만 반환하고, 실패는 `ApiError`로 던진다
 */
@Injectable()
export class IdempotencyService {
  constructor(@Inject(DRIZZLE) private readonly db: Db) {}

  async execute(
    req: IdempotentRequest,
    work: (tx: Tx) => Promise<{ status: number; body: unknown }>,
  ): Promise<IdempotentResponse> {
    if (!req.key) {
      if (req.required) {
        throw new ApiError(
          HttpStatus.BAD_REQUEST,
          'IDEMPOTENCY_KEY_REQUIRED',
          'Idempotency-Key 헤더가 필요합니다',
        );
      }
      return { ...(await this.transaction(work)), replayed: false };
    }
    if (req.key.length > MAX_KEY_LENGTH) {
      throw new ApiError(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_FAILED',
        '요청 형식이 올바르지 않습니다',
        {
          fields: [
            { path: 'Idempotency-Key', reason: `${MAX_KEY_LENGTH}자 이하` },
          ],
        },
      );
    }

    const owner = randomUUID();
    const hash = requestHash(req.method, req.path, req.body);
    const stored = await this.claim(req.scope, req.key, hash, owner);
    if (stored) return { ...stored, replayed: true };

    try {
      return await this.transaction(async (tx) => {
        const result = await work(tx);
        await this.complete(tx, req.scope, req.key!, owner, result);
        return { ...result, replayed: false };
      });
    } catch (err) {
      if (err instanceof ApiError && err.replayable) {
        // 업무는 롤백됐지만 같은 본문이면 같은 오류이므로 응답만 저장
        await this.complete(
          this.db,
          req.scope,
          req.key,
          owner,
          toErrorResponse(err),
        ).catch(() => undefined);
      } else {
        // 놓아 주기에 실패해도 원래 오류를 돌려준다 (키는 locked_until 뒤 넘겨받을 수 있음)
        await this.release(req.scope, req.key, owner).catch(() => undefined);
      }
      throw err;
    }
  }

  /**
   * 업무 트랜잭션. 키가 없어도 잠금을 쥔 채 무한정 기다리지 않게 문장·대기 시간을 제한한다.
   * 운영 DB가 PostgreSQL 15라 트랜잭션 전체 제한(transaction_timeout, 17+)은 쓸 수 없다.
   * 전체 시간이 점유 기한을 넘어도 정합성은 complete의 owner_token 조건이 지킨다 (ERD 7.3)
   */
  private transaction<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT set_config('statement_timeout', ${TX_TIMEOUT}, true), set_config('idle_in_transaction_session_timeout', ${TX_TIMEOUT}, true)`,
      );
      return work(tx);
    });
  }

  /** 보관이 끝난 키를 지우고 그 수를 돌려준다 (매일 정리). 확인 중이라 잠긴 키는 건너뛴다 */
  async purgeExpired(): Promise<number> {
    const result = await this.db.execute(sql`
      DELETE FROM idempotency_keys
       WHERE (scope_type, scope_id, key) IN (
               SELECT scope_type, scope_id, key FROM idempotency_keys
                WHERE ${retentionOver} FOR UPDATE SKIP LOCKED)
         AND ${retentionOver}`);
    return result.rowCount ?? 0;
  }

  /** 주체의 키를 모두 지운다 (탈퇴·비회원 정리). 저장된 응답 본문에 고객 원문 사본이 남지 않게 (ERD 7.3) */
  async deleteScopes(
    tx: Tx,
    type: IdempotencyScope['type'],
    ids: string[],
  ): Promise<void> {
    if (!ids.length) return;
    await tx.execute(sql`
      DELETE FROM idempotency_keys
       WHERE scope_type = ${type} AND scope_id = ANY(${sql.param(ids)}::uuid[])`);
  }

  /** 키를 잡는다. 이미 완료된 키면 저장된 응답을, 새로 잡았으면 null을 돌려준다 */
  private async claim(
    scope: IdempotencyScope,
    key: string,
    hash: string,
    owner: string,
  ): Promise<{ status: number; body: unknown } | null> {
    // 잡을 때마다 보관 기한도 새로 센다 (넘겨받은 키의 응답이 저장되자마자 만료되지 않게)
    const claimed = {
      ownerToken: owner,
      lockedUntil: sql`now() + make_interval(secs => ${LOCK_SECONDS})`,
      expiresAt: sql`now() + make_interval(hours => ${KEEP_HOURS})`,
    };
    const result = await this.db.transaction(async (tx) => {
      const inserted = await tx
        .insert(idempotencyKeys)
        .values({
          scopeType: scope.type,
          scopeId: scope.id,
          key,
          requestHash: hash,
          ...claimed,
        })
        .onConflictDoNothing()
        .returning({ key: idempotencyKeys.key });
      if (inserted.length > 0) return null;

      const [row] = await tx
        .select({
          requestHash: idempotencyKeys.requestHash,
          status: idempotencyKeys.status,
          responseStatus: idempotencyKeys.responseStatus,
          responseBody: idempotencyKeys.responseBody,
          retentionOver,
          lockExpired: sql<boolean>`${idempotencyKeys.lockedUntil} <= now()`,
        })
        .from(idempotencyKeys)
        .where(this.match(scope, key))
        .for('update');
      if (!row) return 'RETRY' as const; // 그 사이 다른 요청이 키를 놓아 줌

      if (row.retentionOver) {
        // 매일 정리(purgeExpired) 전까지 남은 보관 끝난 키는 없는 것으로 보고 덮어씀
        await tx
          .update(idempotencyKeys)
          .set({
            requestHash: hash,
            status: 'IN_PROGRESS',
            responseStatus: null,
            responseBody: null,
            ...claimed,
            createdAt: sql`now()`,
          })
          .where(this.match(scope, key));
        return null;
      }
      if (row.requestHash !== hash) {
        throw new ApiError(
          HttpStatus.CONFLICT,
          'IDEMPOTENCY_KEY_REUSED',
          '같은 Idempotency-Key로 다른 요청을 보냈습니다',
        );
      }
      if (row.status === 'COMPLETED') {
        return { status: row.responseStatus!, body: row.responseBody };
      }
      if (!row.lockExpired) {
        throw inProgress();
      }
      await tx
        .update(idempotencyKeys)
        .set(claimed)
        .where(this.match(scope, key)); // 멈춘 요청의 키를 넘겨받음
      return null;
    });
    return result === 'RETRY' ? this.claim(scope, key, hash, owner) : result;
  }

  /** 응답을 저장한다. 다른 요청이 키를 넘겨받았으면(0행) 실패 → 업무 트랜잭션 롤백 */
  private async complete(
    db: Pick<Db, 'update'>, // 업무 트랜잭션(tx) 또는 롤백 뒤 일반 연결
    scope: IdempotencyScope,
    key: string,
    owner: string,
    response: { status: number; body: unknown },
  ): Promise<void> {
    const updated = await db
      .update(idempotencyKeys)
      .set({
        status: 'COMPLETED',
        responseStatus: response.status,
        responseBody: response.body,
      })
      .where(
        and(
          this.match(scope, key),
          eq(idempotencyKeys.ownerToken, owner),
          eq(idempotencyKeys.status, 'IN_PROGRESS'),
        ),
      )
      .returning({ key: idempotencyKeys.key });
    if (updated.length === 0) throw inProgress();
  }

  private async release(
    scope: IdempotencyScope,
    key: string,
    owner: string,
  ): Promise<void> {
    await this.db
      .delete(idempotencyKeys)
      .where(
        and(
          this.match(scope, key),
          eq(idempotencyKeys.ownerToken, owner),
          eq(idempotencyKeys.status, 'IN_PROGRESS'),
        ),
      );
  }

  private match(scope: IdempotencyScope, key: string) {
    return and(
      eq(idempotencyKeys.scopeType, scope.type),
      eq(idempotencyKeys.scopeId, scope.id),
      eq(idempotencyKeys.key, key),
    );
  }
}

function inProgress(): ApiError {
  return new ApiError(
    HttpStatus.CONFLICT,
    'IDEMPOTENCY_KEY_IN_PROGRESS',
    '같은 요청을 처리하고 있습니다',
  );
}

/** 메서드 + 경로 + 본문의 SHA-256. 본문은 키 순서와 상관없이 같은 값이 나오게 정렬한다 */
export function requestHash(
  method: string,
  path: string,
  body: unknown,
): string {
  return createHash('sha256')
    .update(`${method.toUpperCase()} ${path}\n${canonicalJson(body)}`)
    .digest('hex');
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      // 기본 sort와 같은 코드 단위 순서 (localeCompare는 실행 환경마다 달라 같은 요청의 해시가 바뀔 수 있음). 키는 중복이 없어 0이 필요 없음
      .sort((a, b) => (a < b ? -1 : 1))
      .map(
        (k) =>
          `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`,
      )
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}
