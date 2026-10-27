import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import type { Request } from 'express';
import { z } from 'zod';
import { abandonPendingInterprets } from '../ai/intake-log';
import { ApiError } from '../common/api-error';
import type { Tx } from '../common/idempotency.service';
import { parseBody } from '../common/validation';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import {
  guestSessions,
  quoteItems,
  quoteRevisionItems,
  quotes,
  uploadedFiles,
} from '../db/schema';
import { AuthKeys } from './auth-crypto';
import { AccessTokenAuthenticator, lockActor } from './auth.guard';
import { assertCsrfHeader } from './csrf.guard';
import {
  clearGuestCookie,
  createGuestSession,
  lockCookieSession,
  touchGuestSession,
} from './guest-session';
import { RateLimitService } from './rate-limit.service';

/** 새 비회원 세션 만들기: IP당 1시간 60번 (docs/api.md 0장 호출 제한) */
const START_LIMIT = { count: 60, windowSeconds: 3600 };

export const claimSchema = z.strictObject({
  quoteNo: z.string().min(1).max(20),
});
export const claimResponseSchema = z.strictObject({
  // 옮긴 견적 번호 (가져오려던 견적 + 같은 파일을 쓰는 세션의 다른 견적). 버린 견적은 빼고 번호순
  quoteNos: z.array(z.string()),
});

/** docs/api.md 2장 비회원 세션: 시작과 가져오기 */
@Injectable()
export class GuestSessionService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly access: AccessTokenAuthenticator,
    private readonly rate: RateLimitService,
    private readonly keys: AuthKeys,
  ) {}

  /** POST /guest-session: 유효한 쿠키면 그대로, 없으면(만료·닫힘 포함) 새로 만든다. 로그인 상태면 아무것도 안 한다 */
  async start(request: Request): Promise<void> {
    if (request.headers.authorization !== undefined) return;
    assertCsrfHeader(request);
    if (await touchGuestSession(this.db, request)) return;
    await this.rate.consume(
      `guest-session:IP:${this.keys.subjectHash(request.ip ?? 'unknown')}`,
      START_LIMIT.count,
      START_LIMIT.windowSeconds,
    );
    await createGuestSession(this.db, request);
  }

  /**
   * POST /guest-session/claim: 로그인·가입 직후 그 견적과 연결된 묶음(파일·견적)의 주인을 계정으로 바꾼다.
   * 번호·분석·AI 해석 회차·리비전은 같은 행이라 그대로. 회원 DRAFT 상한은 적용하지 않는다 (ERD 5.12 가져오기)
   */
  async claim(request: Request, body: unknown) {
    const user = await this.access.authenticate(request);
    if (user.role !== 'CUSTOMER')
      throw new ApiError(
        HttpStatus.FORBIDDEN,
        'FORBIDDEN',
        '고객 계정만 가져올 수 있습니다',
      );
    const { quoteNo } = parseBody(claimSchema, body);
    const result = await this.db.transaction(async (tx) => {
      // 잠금 순서: 사용자 → 비회원 세션 → 파일 → 견적 (ERD 1.5)
      await lockActor(tx, user);
      const session = await lockCookieSession(tx, request);
      // 세션 잠금을 기다린 뒤 읽으므로, 같은 요청이 먼저 끝났으면 이미 내 견적으로 보인다
      const [quote] = await tx
        .select({
          id: quotes.id,
          customerId: quotes.customerId,
          guestSessionId: quotes.guestSessionId,
        })
        .from(quotes)
        .where(and(eq(quotes.quoteNo, quoteNo), isNull(quotes.deletedAt)));
      // 재시도: 이미 옮긴 견적이면 세션이 닫혔어도 성공
      if (quote && quote.customerId === user.id)
        return { closed: false, quoteNos: [quoteNo] };
      if (!session)
        throw new ApiError(
          HttpStatus.CONFLICT,
          'GUEST_SESSION_NOT_CLAIMABLE',
          '비회원 세션이 만료됐거나 닫혀 가져올 수 없습니다',
        );
      if (!quote || quote.guestSessionId !== session)
        throw new ApiError(
          HttpStatus.NOT_FOUND,
          'NOT_FOUND',
          '견적을 찾을 수 없습니다',
        );
      const bundle = await bundleOf(tx, session, quote.id);
      // 세션 배타 잠금으로 비회원 쓰기가 막혀 묶음은 그대로다. 그래도 잠금 순서대로 행을 잡는다
      await tx
        .select({ id: uploadedFiles.id })
        .from(uploadedFiles)
        .where(inArray(uploadedFiles.id, bundle.files))
        .orderBy(asc(uploadedFiles.id))
        .for('update');
      const moved = await tx
        .select({ quoteNo: quotes.quoteNo, deletedAt: quotes.deletedAt })
        .from(quotes)
        .where(inArray(quotes.id, bundle.quotes))
        .orderBy(asc(quotes.id))
        .for('update');
      // 소유 조건까지 걸어 갱신한다 (ERD 1.5 조건부 갱신)
      await tx
        .update(uploadedFiles)
        .set({ ownerId: user.id, guestSessionId: null })
        .where(
          and(
            inArray(uploadedFiles.id, bundle.files),
            eq(uploadedFiles.guestSessionId, session),
          ),
        );
      await tx
        .update(quotes)
        .set({ customerId: user.id, guestSessionId: null })
        .where(
          and(
            inArray(quotes.id, bundle.quotes),
            eq(quotes.guestSessionId, session),
          ),
        );
      // 진행 중이던 비회원 해석은 저장할 때 주인이 달라 실패한다. 회원이 5분 막히지 않게 지금 닫는다
      await abandonPendingInterprets(tx, bundle.quotes);
      const left = await remains(tx, session);
      await tx
        .update(guestSessions)
        .set({ claimedBy: user.id, ...(left ? {} : { closedAt: sql`now()` }) })
        .where(eq(guestSessions.id, session));
      return {
        closed: !left,
        quoteNos: moved
          .filter((q) => q.deletedAt === null)
          .map((q) => q.quoteNo)
          // 번호가 하루 9,999를 넘으면 자릿수가 늘어 숫자 기준으로 정렬
          .sort((a, b) => a.localeCompare(b, 'en', { numeric: true })),
      };
    });
    // 커밋된 뒤에만 쿠키를 지운다 (커밋 실패면 세션이 그대로라 쿠키도 남아야 함)
    if (result.closed) clearGuestCookie(request);
    return { quoteNos: result.quoteNos };
  }
}

/**
 * 견적 하나에서 시작해 파일↔견적 연결을 끝까지 따라간 세션 안의 묶음 (ERD 5.12).
 * 파일 = 품목(뺀 품목 포함)·리비전 품목·사양서, 견적 = 그 파일들을 쓰는 세션의 견적(버린 견적 포함).
 * 한 파일의 주인이 둘로 갈리지 않게 함께 옮긴다
 */
async function bundleOf(tx: Tx, session: string, quoteId: string) {
  const quoteIds = new Set([quoteId]);
  const fileIds = new Set<string>();
  let frontier = [quoteId];
  while (frontier.length) {
    const used = await tx
      .select({ id: uploadedFiles.id })
      .from(uploadedFiles)
      .where(
        and(
          eq(uploadedFiles.guestSessionId, session),
          or(
            inArray(
              uploadedFiles.id,
              tx
                .select({ id: quoteItems.fileId })
                .from(quoteItems)
                .where(inArray(quoteItems.quoteId, frontier)),
            ),
            inArray(
              uploadedFiles.id,
              tx
                .select({ id: quoteRevisionItems.fileId })
                .from(quoteRevisionItems)
                .where(inArray(quoteRevisionItems.quoteId, frontier)),
            ),
            inArray(
              uploadedFiles.id,
              tx
                .select({ id: quotes.specFileId })
                .from(quotes)
                .where(inArray(quotes.id, frontier)),
            ),
          ),
        ),
      );
    const fresh = used.map((f) => f.id).filter((id) => !fileIds.has(id));
    fresh.forEach((id) => fileIds.add(id));
    if (!fresh.length) break;
    const sharing = await tx
      .select({ id: quotes.id })
      .from(quotes)
      .where(
        and(
          eq(quotes.guestSessionId, session),
          notInArray(quotes.id, [...quoteIds]),
          or(
            inArray(quotes.specFileId, fresh),
            inArray(
              quotes.id,
              tx
                .select({ id: quoteItems.quoteId })
                .from(quoteItems)
                .where(inArray(quoteItems.fileId, fresh)),
            ),
            inArray(
              quotes.id,
              tx
                .select({ id: quoteRevisionItems.quoteId })
                .from(quoteRevisionItems)
                .where(inArray(quoteRevisionItems.fileId, fresh)),
            ),
          ),
        ),
      );
    frontier = sharing.map((q) => q.id);
    frontier.forEach((id) => quoteIds.add(id));
  }
  return { quotes: [...quoteIds], files: [...fileIds] };
}

/** 세션에 남은 것: 삭제되지 않은 3D 파일·업로드 중인 파일·버리지 않은 견적. 견적에 붙지 않은 사양서는 세지 않는다 */
async function remains(tx: Tx, session: string): Promise<boolean> {
  const { rows } = await tx.execute<{ remaining: boolean }>(sql`
    SELECT EXISTS (
      SELECT 1 FROM ${uploadedFiles}
      WHERE ${uploadedFiles.guestSessionId} = ${session} AND ${uploadedFiles.deletedAt} IS NULL
        AND (${uploadedFiles.kind} = 'MODEL' OR ${uploadedFiles.status} = 'UPLOADING')
    ) OR EXISTS (
      SELECT 1 FROM ${quotes}
      WHERE ${quotes.guestSessionId} = ${session} AND ${quotes.deletedAt} IS NULL
    ) AS remaining`);
  return rows[0]?.remaining ?? false;
}
