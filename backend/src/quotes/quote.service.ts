import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Request } from 'express';
import {
  clearedKeys,
  quoteKeywords,
  recordedKeywords,
  withoutKeywordChecks,
} from '../ai/keyword-context';
import { QuoteIntakeService } from '../ai/quote-intake.service';
import { RateLimitService } from '../auth/rate-limit.service';
import { ApiError } from '../common/api-error';
import { IdempotencyService, type Tx } from '../common/idempotency.service';
import { parseBody } from '../common/validation';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { PgListener } from '../db/pg-listener';
import { dfmEvaluationOptions } from '../dfm/dfm-check-setting';
import type { DfmEvaluationOptions } from '../dfm/measurement-status.schema';
import * as s from '../db/schema';
import {
  issuedQuote,
  loadMasterNames,
  quoteCodes,
  quoteDocument,
  recipientText,
  supplierFromEnv,
  type ConfigReader,
} from '../documents/business-documents';
import { renderPdf } from '../documents/pdf-renderer';
import type { PolicySnapshot } from '../policy/policy.schema';
import { summarizeQuote } from '../pricing/pricing-engine';
import {
  DfmExplanationRunner,
  type DfmExplanationJob,
} from './dfm-explanation.runner';
import { QuoteAccess, type QuoteActor } from './quote-access';
import { quoteEventStream } from './quote-events';
import {
  resolveQuoteAnalysis,
  type QuoteItem,
  type ModelFile,
} from './quote-analysis';
import {
  calculateQuoteResult,
  PREVIEW_REVIEW_NOTICE,
  validateQuoteOptions,
  type CalculationItem,
  type QuoteCalculation,
  type ReviewReason,
} from './quote-calculation';
import { customerReviewReasons } from './customer-review-reasons';
import { QuoteRagService } from './quote-rag.service';
import {
  analysisCandidates,
  assertEditable,
  activeQuotePolicy,
  computableAnalyses,
  dateOnly,
  filesByPublicId,
  lastItemNo,
  quoteClock,
  quoteFiles,
  quoteItems,
  type EditMode,
  type QuoteRow,
} from './quote.repository';
import { quotedPastExpiry } from './quote-expiry-rule';
import { firstFileProblem, type FileProblem } from '../files/file-errors';
import {
  estimateSchema,
  finalizeSchema,
  quoteListQuerySchema,
  quoteListResponseSchema,
  revisionSchema,
  type EstimateCommand,
  type FinalizedQuote,
  type RevisionCommand,
} from './quote.schema';
import { persistQuote, saveRevisedItems } from './quote-persistence';
import {
  listRevisions,
  readFinalizedQuote,
  readRevisionDetail,
} from './quote-read';
import { newFileIds, revisedItems } from './quote-revision';

const PRICED = new Set<QuoteRow['status']>(['QUOTED', 'ACCEPTED', 'EXPIRED']);
const FILE_PROBLEM_MESSAGES: Record<FileProblem, string> = {
  FILE_DELETED: '원본 파일을 사용할 수 없습니다',
  FILE_NOT_READY: '파일 업로드를 완료해 주세요',
  FILE_INVALID: '파일을 다시 업로드해 주세요',
};
// 만료 작업(ERD 4.17)이 아직 돌지 않았어도 기한이 지난 QUOTED는 EXPIRED로 보여 준다
const LISTED_STATUS = sql<
  QuoteRow['status']
>`CASE WHEN ${quotedPastExpiry} THEN 'EXPIRED'::quote_status ELSE ${s.quotes.status} END`;
type Issued = {
  response: { status: number; body: unknown };
  explanation: DfmExplanationJob;
};

@Injectable()
export class QuoteService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly access: QuoteAccess,
    private readonly intake: QuoteIntakeService,
    private readonly rag: QuoteRagService,
    private readonly idempotency: IdempotencyService,
    private readonly rate: RateLimitService,
    private readonly config: ConfigService,
    private readonly listener: PgListener,
    private readonly explanations: DfmExplanationRunner,
  ) {}

  /** 소유 확인(404) 뒤 계산할 메시의 임베딩을 잠금 밖에서 만든다 (ERD 4.12). revision이면 요청 품목(새 파일 포함) 기준 */
  private async prepare(
    actor: QuoteActor,
    quoteNo: string,
    limited = false,
    revision?: unknown,
  ) {
    const rows = await this.db.transaction(async (tx) => {
      await this.access.lock(tx, actor);
      const quote = await this.access.owned(tx, actor, quoteNo);
      if (quote.status !== 'DRAFT' && quote.status !== 'QUOTED') return [];
      const items = await quoteItems(tx, quote.id);
      const input = revisionSchema.safeParse(revision);
      if (!input.success) return computableAnalyses(tx, items);
      const files = await filesByPublicId(tx, newFileIds(input.data));
      try {
        // 번호는 임베딩 준비에 쓰지 않아 0부터. 검증 오류는 잠근 뒤 처리 순서대로 다시 낸다
        const change = revisedItems(
          items,
          0,
          input.data.items,
          files,
          quote,
          quote.updatedAt,
        );
        return computableAnalyses(tx, change.items);
      } catch {
        return computableAnalyses(tx, items);
      }
    });
    if (limited)
      await this.rate.consume(`estimate:${actor.kind}:${actor.id}`, 60, 60);
    await this.rag.prepare(rows);
  }

  async estimate(request: Request, quoteNo: string, body: unknown) {
    const actor = await this.access.authenticate(request);
    await this.prepare(actor, quoteNo, true);
    const input = parseBody(estimateSchema, body);
    return this.db.transaction(async (tx) => {
      const locked = await this.lockQuote(tx, actor, quoteNo, 'estimate');
      const context = await this.calculate(
        tx,
        locked,
        this.previewOptions(locked.items, input),
        input.requestedDueDate,
        true,
      );
      const { calculation, policy } = context;
      const notice =
        PREVIEW_REVIEW_NOTICE[
          context.quote.status === 'QUOTED' ? 'QUOTED' : 'DRAFT'
        ];
      return {
        currency: 'KRW' as const,
        items: calculation.items.map(({ response }) => ({
          ...response,
          // 이 품목만 견적 받을 때 합계(견적 합계와 같은 100원 반올림 · 부가세). 재질마다 모델 금액을 보일 때 쓴다 (2026-11-13 QA 87번)
          itemTotalWithVat:
            response.price && response.leadTimeBusinessDays !== null
              ? summarizeQuote(policy, locked.clock.date, [
                  {
                    lineTotal: response.price.lineTotal,
                    leadTimeBusinessDays: response.leadTimeBusinessDays,
                  },
                ]).totalWithVat
              : null,
        })),
        summary: calculation.summary,
        reviewRequired: calculation.reasons.length > 0,
        reviewItemNos: this.reviewItems(calculation.reasons),
        reviewNotice: calculation.reasons.length ? notice : null,
        reviewReasons: customerReviewReasons(policy, calculation),
      };
    });
  }

  /** 견적 받기·옵션 변경의 멱등성 범위 (Idempotency-Key 권장) */
  private idempotent(
    request: Request,
    actor: QuoteActor,
    body: unknown,
    work: (tx: Tx) => Promise<{ status: number; body: unknown }>,
  ) {
    return this.idempotency.execute(
      {
        scope: {
          type: actor.kind === 'GUEST' ? 'GUEST' : 'USER',
          id: actor.id,
        },
        key: request.get('Idempotency-Key'),
        required: false,
        method: request.method,
        path: request.path,
        body,
      },
      work,
    );
  }

  async finalize(request: Request, quoteNo: string, body: unknown) {
    const actor = await this.access.authenticate(request);
    await this.prepare(actor, quoteNo);
    return this.issueAfterCommit(request, actor, body, async (tx) => {
      const input = parseBody(finalizeSchema, body);
      const locked = await this.lockQuote(tx, actor, quoteNo, 'finalize');
      const context = await this.calculate(
        tx,
        locked,
        locked.items,
        input.requestedDueDate,
        false,
      );
      const { reasons } = context.calculation;
      this.assertGuestReview(actor, reasons);
      if (reasons.length && !input.acceptReview)
        this.reviewConfirmationRequired(context, 'DRAFT');
      return this.issue(tx, actor, context);
    });
  }

  /** 리비전을 저장하는 요청: 커밋된 뒤에 DFM 설명을 시작한다 (재전송 응답이면 work가 돌지 않아 시작 안 함) */
  private async issueAfterCommit(
    request: Request,
    actor: QuoteActor,
    body: unknown,
    work: (tx: Tx) => Promise<Issued>,
  ) {
    let explanation: DfmExplanationJob | undefined;
    const response = await this.idempotent(request, actor, body, async (tx) => {
      const issued = await work(tx);
      explanation = issued.explanation;
      return issued.response;
    });
    this.explanations.start(explanation);
    return response;
  }

  /** 검토로 넘어가는 결과를 고객이 확인하지 않았으면 저장하지 않는다 (견적 받기·옵션 변경 공통) */
  private reviewConfirmationRequired(
    {
      policy,
      calculation,
    }: { policy: PolicySnapshot; calculation: QuoteCalculation },
    stage: keyof typeof PREVIEW_REVIEW_NOTICE,
  ): never {
    const { reasons } = calculation;
    throw new ApiError(
      409,
      'REVIEW_CONFIRMATION_REQUIRED',
      stage === 'DRAFT'
        ? '운영자 확인이 필요한 견적입니다'
        : '운영자 확인이 필요한 변경입니다',
      {
        reviewNotice: PREVIEW_REVIEW_NOTICE[stage],
        reviewItemNos: this.reviewItems(reasons),
        reviewReasons: customerReviewReasons(policy, calculation),
      },
    );
  }

  /**
   * 옵션 변경 → 새 리비전 (docs/api.md 5장 POST /quotes/{quoteNo}/revisions, ERD 4.16).
   * 판정 순서: 소유 404 → 멱등성 → 파일·견적 잠금 → 만료 410·상태 409 → 기준 리비전 409 → 품목 목록 400·404
   * → 파일(삭제·업로드 중·INVALID) → 분석 중 409 → 옵션 400 → 검토 대상이면 비회원 401·확인 없음 409
   */
  async revise(request: Request, quoteNo: string, body: unknown) {
    const actor = await this.access.authenticate(request);
    await this.prepare(actor, quoteNo, false, body);
    return this.issueAfterCommit(request, actor, body, async (tx) => {
      const input = parseBody(revisionSchema, body);
      const locked = await this.lockQuote(tx, actor, quoteNo, 'revise', input);
      const { quote, clock } = locked;
      const change = revisedItems(
        locked.items,
        await lastItemNo(tx, quote.id),
        input.items,
        locked.files,
        quote,
        clock.now,
      );
      const context = await this.calculate(
        tx,
        locked,
        change.items,
        input.requestedDueDate,
        false,
      );
      const { reasons } = context.calculation;
      this.assertGuestReview(actor, reasons);
      if (reasons.length && !input.acceptReview)
        this.reviewConfirmationRequired(context, 'QUOTED');
      await saveRevisedItems(tx, change, clock.now);
      return this.issue(tx, actor, context);
    });
  }

  /** 리비전 목록 (고객 본인·운영자·관리자). 확정 전(DRAFT)은 빈 목록 */
  async revisions(request: Request, quoteNo: string) {
    const actor = await this.access.authenticate(request, true);
    return this.db.transaction(async (tx) => {
      await this.access.lock(tx, actor);
      const quote = await this.access.owned(tx, actor, quoteNo);
      return { items: await listRevisions(tx, quote.id) };
    });
  }

  /** 리비전 상세 (품목별). 운영자·관리자 응답에는 원가·마진과 RAG 근거 */
  async revision(request: Request, quoteNo: string, revisionNo: number) {
    const actor = await this.access.authenticate(request, true);
    return this.db.transaction(async (tx) => {
      await this.access.lock(tx, actor);
      const quote = await this.access.owned(tx, actor, quoteNo);
      // DB integer 범위 밖 번호는 조회하지 않는다 (범위 오류 500 대신 없는 차수)
      const detail =
        revisionNo >= 1 && revisionNo <= 2_147_483_647
          ? await readRevisionDetail(
              tx,
              quote,
              revisionNo,
              actor.kind === 'STAFF',
            )
          : null;
      if (!detail)
        throw new ApiError(404, 'NOT_FOUND', '리비전을 찾을 수 없습니다');
      return detail;
    });
  }

  /** 비회원은 검토 건을 만들지 않는다 → 로그인·가져오기 뒤 다시 요청 (견적 받기·옵션 변경) */
  private assertGuestReview(actor: QuoteActor, reasons: ReviewReason[]) {
    if (actor.kind === 'GUEST' && reasons.length)
      throw new ApiError(
        401,
        'LOGIN_REQUIRED',
        '운영자 검토를 위해 로그인해 주세요',
        { reason: 'REVIEW_REQUIRED' },
      );
  }

  /** 리비전 저장 → QUOTED 또는 IN_REVIEW(검토 건), 현재 견적 상세로 응답 */
  private async issue(
    tx: Tx,
    actor: QuoteActor,
    context: Awaited<ReturnType<QuoteService['calculate']>>,
  ): Promise<Issued> {
    const { quote: updated, explanation } = await persistQuote(
      tx,
      context.quote,
      actor,
      {
        ...context,
        businessStart: this.config.get<number>('REVIEW_BUSINESS_START_HOUR', 9),
        businessEnd: this.config.get<number>('REVIEW_BUSINESS_END_HOUR', 18),
      },
    );
    return {
      response: { status: 201, body: await readFinalizedQuote(tx, updated) },
      explanation,
    };
  }

  /** 내 견적 목록 (docs/api.md 5장 GET /quotes). 비회원은 현재 세션의 견적, 버린 견적 제외 */
  async list(request: Request, input: unknown) {
    const actor = await this.access.authenticate(request);
    const query = parseBody(quoteListQuerySchema, input);
    let owner;
    if (actor.kind === 'USER') owner = eq(s.quotes.customerId, actor.id);
    if (actor.kind === 'GUEST') owner = eq(s.quotes.guestSessionId, actor.id);
    if (!owner)
      throw new ApiError(403, 'FORBIDDEN', '고객만 요청할 수 있습니다');
    // shortcut: quotes에 소유자 인덱스가 없어 표를 훑는다. 견적이 수만 건을 넘으면 (소유자, created_at) 인덱스 추가
    const match = and(
      owner,
      isNull(s.quotes.deletedAt),
      query.status ? eq(LISTED_STATUS, query.status) : undefined,
    );
    return this.db.transaction(async (tx) => {
      await this.access.lock(tx, actor);
      const rows = await tx
        .select({
          quoteNo: s.quotes.quoteNo,
          status: LISTED_STATUS,
          revisionNo: s.quotes.currentRevisionNo,
          itemsCount: sql<number>`(SELECT count(*)::int FROM ${s.quoteItems} WHERE ${s.quoteItems.quoteId} = ${s.quotes.id} AND ${s.quoteItems.removedAt} IS NULL)`,
          fileNames: sql<
            (string | null)[]
          >`(SELECT coalesce(json_agg(f.original_name ORDER BY qi.item_no), '[]'::json) FROM ${s.quoteItems} qi JOIN ${s.uploadedFiles} f ON f.id = qi.file_id WHERE qi.quote_id = ${s.quotes.id} AND qi.removed_at IS NULL)`,
          total: s.quoteRevisions.totalKrw,
          vat: s.quoteRevisions.vatKrw,
          expiresAt: s.quotes.expiresAt,
          createdAt: s.quotes.createdAt,
          orderNo: s.orders.orderNo,
        })
        .from(s.quotes)
        .leftJoin(
          s.quoteRevisions,
          and(
            eq(s.quoteRevisions.quoteId, s.quotes.id),
            eq(s.quoteRevisions.revisionNo, s.quotes.currentRevisionNo),
          ),
        )
        // orders.quote_id는 유일하다 → 견적당 최대 한 줄
        .leftJoin(s.orders, eq(s.orders.quoteId, s.quotes.id))
        .where(match)
        .orderBy(desc(s.quotes.createdAt), desc(s.quotes.quoteNo))
        .limit(query.size)
        .offset((query.page - 1) * query.size);
      const [aggregate] = await tx
        .select({ total: count() })
        .from(s.quotes)
        .where(match);
      return quoteListResponseSchema.parse({
        items: rows.map(({ total, vat, expiresAt, createdAt, ...row }) => ({
          ...row,
          // 검토 중·반려 견적은 일부 품목에 가격이 없을 수 있어 합계를 보여 주지 않는다
          totalWithVat:
            PRICED.has(row.status) && total !== null && vat !== null
              ? total + vat
              : null,
          currency: 'KRW',
          expiresAt: expiresAt?.toISOString() ?? null,
          createdAt: createdAt.toISOString(),
        })),
        page: query.page,
        size: query.size,
        total: aggregate?.total ?? 0,
      });
    });
  }

  /**
   * 변경 신호 스트림. 소유는 연결할 때 한 번만 확인한다.
   * shortcut: 연결 수 제한·토큰 만료 시 끊기 없음 (신호에 내용이 없고 다시 조회할 때 권한을 확인), 남용이 보이면 추가
   */
  async events(request: Request, quoteNo: string) {
    const actor = await this.access.authenticate(request);
    await this.db.transaction(async (tx) => {
      await this.access.lock(tx, actor);
      await this.access.owned(tx, actor, quoteNo);
    });
    return quoteEventStream(this.listener, quoteNo);
  }

  async get(request: Request, quoteNo: string) {
    return this.read(
      request,
      await this.access.authenticate(request, true),
      quoteNo,
    );
  }

  private async read(request: Request, actor: QuoteActor, quoteNo: string) {
    const result = await this.db.transaction(async (tx) => {
      await this.access.lock(tx, actor);
      const quote = await this.access.owned(tx, actor, quoteNo);
      // 조회 도중 승인/새 리비전 변경과 섞이지 않도록 견적을 공유 잠금으로 다시 읽는다.
      const [stable] = await tx
        .select()
        .from(s.quotes)
        .where(eq(s.quotes.id, quote.id))
        .for('share');
      if (!stable) throw new Error('견적 조회 중 행이 사라졌습니다');
      if (stable.currentRevisionNo !== null)
        return readFinalizedQuote(tx, stable, actor.kind === 'STAFF');
      // 운영자·관리자도 고객과 같은 접수용 형식 (api.md 5장 "운영자·관리자가 조회해도 같다")
      return actor.kind === 'STAFF' ? this.intake.response(tx, stable) : null;
    });
    return result ?? this.intake.get(request, quoteNo);
  }

  /**
   * 견적서 PDF (P1). 권한은 상세 조회와 같되 비회원은 받지 못한다(받는 분 이름이 없어 문서가 비고, 화면은 로그인으로 보낸다. 2차 QA 15).
   * 직원이 받아도 고객용 값만 그린다
   */
  async pdf(request: Request, quoteNo: string) {
    const actor = await this.access.authenticate(request, true);
    if (actor.kind === 'GUEST')
      throw new ApiError(
        401,
        'LOGIN_REQUIRED',
        '견적서 PDF는 로그인한 뒤 받을 수 있습니다',
      );
    return QuoteService.documentPdf(
      this.db,
      this.config,
      issuedQuote(await this.read(request, actor, quoteNo)),
    );
  }

  /** 견적서 PDF 파일. 권한 확인은 부르는 쪽이 한다 (조회 API, 메일 첨부 S15P31D110-362) */
  static async documentPdf(
    db: Db,
    config: ConfigReader | undefined,
    quote: FinalizedQuote,
  ) {
    const codes = quoteCodes(quote);
    const names = await loadMasterNames(db, codes.materials, codes.finishes);
    // 견적서 받는 분은 구매자인 회원이다. 주문 여부·배송지로 바꾸지 않는다(5차 QA 리뷰).
    // 비회원 견적은 행이 없다
    const [owner] = await db
      .select({ name: s.users.name, phone: s.users.phone })
      .from(s.quotes)
      .innerJoin(s.users, eq(s.users.id, s.quotes.customerId))
      .where(eq(s.quotes.quoteNo, quote.quoteNo));
    return {
      fileName: `quote-${quote.quoteNo}-r${quote.revisionNo}.pdf`,
      body: await renderPdf(
        quoteDocument(quote, names, new Date(), {
          supplier: supplierFromEnv(config),
          recipient: recipientText(
            owner ? { recipientName: owner.name, phone: owner.phone } : null,
            null,
          ),
        }),
      ),
    };
  }

  /**
   * 공통 잠금 순서: 주체 → 파일(공유, id 순 한 번에) → 견적(배타). 그다음 만료·상태를 본다.
   * newFiles: 옵션 변경의 새 품목 파일(공개 id). 기존 품목·사양서 파일과 함께 잠근다
   */
  private async lockQuote(
    tx: Tx,
    actor: QuoteActor,
    quoteNo: string,
    mode: EditMode,
    revision?: Pick<RevisionCommand, 'baseRevisionNo' | 'items'>,
  ) {
    await this.access.lock(tx, actor);
    const initial = await this.access.owned(tx, actor, quoteNo);
    const before = await quoteItems(tx, initial.id);
    // 남의 파일은 잠그지 않는다 (404는 revisedItems가 낸다)
    const newFiles = revision ? newFileIds(revision) : [];
    const requested = (await filesByPublicId(tx, newFiles)).filter(
      (f) =>
        f.ownerId === initial.customerId &&
        f.guestSessionId === initial.guestSessionId,
    );
    const files = await quoteFiles(
      tx,
      [
        ...before.map((i) => i.fileId),
        ...(initial.specFileId ? [initial.specFileId] : []),
        ...requested.map((f) => f.id),
      ],
      true,
    );
    const quote = await this.access.owned(tx, actor, quoteNo, true);
    const clock = await quoteClock(tx);
    assertEditable(quote, clock.now, mode);
    // 잠그는 사이 다른 옵션 변경이 끝났으면 품목 바뀜(다시 시도)이 아니라 새로고침 안내 (api.md 5장 처리 순서 2)
    if (revision && quote.currentRevisionNo !== revision.baseRevisionNo)
      throw new ApiError(
        409,
        'QUOTE_REVISION_CHANGED',
        '견적이 바뀌었습니다. 새로고침해 주세요',
      );
    const items = await quoteItems(tx, quote.id);
    if (!items.length)
      throw new ApiError(400, 'VALIDATION_FAILED', '견적 품목을 추가해 주세요');
    if (
      quote.specFileId !== initial.specFileId ||
      items.some((i) => !files.some((f) => f.id === i.fileId))
    )
      throw new ApiError(
        409,
        'QUOTE_NOT_READY',
        '품목이 변경되었습니다. 다시 시도해 주세요',
        { itemNos: items.map((i) => i.itemNo) },
      );
    return { quote, items, files, clock };
  }

  /**
   * 현재 정책으로 품목 계산·DFM·검토 사유 판정 (미리보기·견적 받기·옵션 변경 공통).
   * dueDate: 생략하면 저장된 희망 납기, null이면 희망 납기 없이
   */
  private async calculate(
    tx: Tx,
    { quote, files, clock }: Awaited<ReturnType<QuoteService['lockQuote']>>,
    items: QuoteItem[],
    dueDate: string | null | undefined,
    preview: boolean,
  ) {
    const { id: policyId, policy } = await activeQuotePolicy(tx);
    const entries = await this.measurements(
      tx,
      quote,
      policy,
      items,
      files,
      preview,
    );
    const extra = await this.reviewReasons(
      tx,
      quote,
      policy.settings.REVIEW,
      items,
    );
    const requestedDueDate =
      dueDate === undefined ? dateOnly(quote.requestedDueDate) : dueDate;
    const calculation = calculateQuoteResult(
      policy,
      clock.date,
      requestedDueDate,
      entries,
      quote.status === 'DRAFT' && quote.needsReview,
      extra,
      preview,
    );
    return {
      quote,
      policyId,
      policy,
      now: clock.now,
      requestedDueDate,
      calculation,
    };
  }

  /**
   * 품목마다 파일 확인 → 계산에 쓸 분석 선택 → RAG 검색. 미리보기·확정과 운영자 조정(ERD 4.15)이 같이 쓴다.
   * 계산 가능한 결과 없이 분석 중인 품목이 있으면 409 QUOTE_NOT_READY.
   * preview(가격 미리보기)면 그 품목을 analysisPending으로 넘기고 나머지를 계산한다
   */
  async measurements(
    tx: Tx,
    quote: QuoteRow,
    policy: PolicySnapshot,
    items: QuoteItem[],
    files: ModelFile[],
    preview = false,
  ) {
    this.validateFiles(quote, items, files);
    const candidates = await analysisCandidates(
      tx,
      items.map((i) => i.fileId),
    );
    const currentIds = files.flatMap((f) =>
      f.currentAnalysisJobId ? [f.currentAnalysisJobId] : [],
    );
    const jobs = currentIds.length
      ? await tx
          .select()
          .from(s.analysisJobs)
          .where(inArray(s.analysisJobs.id, currentIds))
      : [];
    const options = await dfmEvaluationOptions(tx);
    const entries = items.map((item) =>
      this.measurement(policy, item, files, jobs, candidates, options),
    );
    const pending = entries
      .filter((entry) => entry.analysisPending)
      .map((entry) => entry.item.itemNo);
    if (pending.length && !preview)
      throw new ApiError(409, 'QUOTE_NOT_READY', '파일을 분석하고 있습니다', {
        itemNos: pending,
      });
    for (const entry of entries)
      await this.searchRag(tx, quote, policy, entry, preview);
    return entries;
  }

  /** 품목 하나: 계산에 쓸 분석 선택 (measurements. 파일은 validateFiles가 먼저 확인) */
  private measurement(
    policy: PolicySnapshot,
    item: QuoteItem,
    files: ModelFile[],
    jobs: (typeof s.analysisJobs.$inferSelect)[],
    candidates: Awaited<ReturnType<typeof analysisCandidates>>,
    options: DfmEvaluationOptions,
  ): CalculationItem {
    const file = files.find((f) => f.id === item.fileId)!;
    const { selected, material, job, pending, complexModel } =
      resolveQuoteAnalysis(
        policy,
        item,
        file,
        jobs.find((j) => j.id === file.currentAnalysisJobId),
        candidates,
        options,
      );
    return {
      item,
      file,
      analysis: selected.analysis,
      analysisComplete: selected.complete,
      complexModel,
      // 분석 중이면 이전 시도의 DFM 판정을 보여 주지 않는다.
      dfm: material && !pending ? selected.dfm : null,
      analysisStatus: job?.status ?? (pending ? 'QUEUED' : null),
      analysisPending: pending,
      rag: { available: false, embeddingVersion: null, matches: [] },
    };
  }

  /** 가격을 계산할 수 있는 품목만 같은 재질 출력 이력을 찾는다 (measurements) */
  private async searchRag(
    tx: Tx,
    quote: QuoteRow,
    policy: PolicySnapshot,
    entry: CalculationItem,
    preview: boolean,
  ) {
    const options = validateQuoteOptions(
      policy,
      entry.item,
      (quote.status === 'DRAFT' && quote.needsReview) || preview,
    );
    if (
      entry.dfm?.canCalculate &&
      entry.analysis &&
      options &&
      !options.unknown &&
      entry.item.quantity !== null
    )
      entry.rag = await this.rag.search(
        tx,
        entry.analysis,
        options.material.code,
        policy.settings.RAG.top_k,
        // 미리보기는 조건을 바꿀 때마다 불려 같은 경고가 쌓이므로 견적 받기 · 조건 바꾸기 저장만 로그를 남긴다
        !preview,
      );
  }

  private previewOptions(items: QuoteItem[], input: EstimateCommand) {
    const patches = input.items ?? [];
    if (
      new Set(patches.map((i) => i.itemNo)).size !== patches.length ||
      patches.some((i) => !items.some((saved) => saved.itemNo === i.itemNo))
    )
      throw new ApiError(
        400,
        'VALIDATION_FAILED',
        '이 견적의 품목을 중복 없이 지정해 주세요',
      );
    return items.map((item) => {
      const patch = patches.find((p) => p.itemNo === item.itemNo);
      return patch
        ? {
            ...item,
            ...patch,
            layerHeightMm: patch.layerHeightMm?.toString() ?? null,
          }
        : item;
    });
  }

  /** 품목 파일 전체: 남의 파일·3D가 아닌 파일 404 → 파일 상태(ERD 1.9 순서, 같은 종류면 앞 품목) */
  private validateFiles(
    quote: QuoteRow,
    items: QuoteItem[],
    files: ModelFile[],
  ) {
    const entries = items.map((item) => ({
      itemNo: item.itemNo,
      file: files.find((f) => f.id === item.fileId)!,
    }));
    const foreign = entries.find(
      ({ file }) =>
        file.ownerId !== quote.customerId ||
        file.guestSessionId !== quote.guestSessionId ||
        file.kind !== 'MODEL',
    );
    if (foreign)
      throw new ApiError(404, 'NOT_FOUND', '품목 파일을 찾을 수 없습니다', {
        itemNo: foreign.itemNo,
      });
    const problem = firstFileProblem(entries, (entry) => entry.file);
    if (problem)
      throw new ApiError(
        problem.status,
        problem.code,
        FILE_PROBLEM_MESSAGES[problem.code],
        { itemNo: problem.entry.itemNo },
      );
  }

  private async reviewReasons(
    tx: Tx,
    quote: QuoteRow,
    rules: { keywords: string[]; prohibited_keywords: string[] },
    items: QuoteItem[],
  ) {
    if (quote.status !== 'DRAFT') return this.manualPriceReasons(tx, quote);
    const logs = await tx
      .select()
      .from(s.aiCallLogs)
      .where(
        and(
          eq(s.aiCallLogs.quoteId, quote.id),
          eq(s.aiCallLogs.kind, 'INTERPRET'),
        ),
      );
    const relevant = logs.filter(
      (l) => l.inputFileId === null || l.inputFileId === quote.specFileId,
    );
    // 해석 회차에서 Qwen이 "그 뜻이 아님"으로 본 곳은 빼고(B-01), 판정이 없는 글은 지금처럼 검토로 보낸다.
    // 해석 기록은 판정 자체(주변 글·근거)를 빼고 읽고, 고객 글에서 모두 풀린 키워드는 그 안에서도 푼다.
    // 단 대상 해석 회차가 판정을 거치고도 남긴 키워드(result.flaggedKeywords)는 풀지 않는다: 고객 글 목록에는
    // 사양서 글이 없어서, 사양서에서 "그 뜻 맞음"이던 키워드가 풀릴 수 있다(MR !331 리뷰 P3 후속).
    // 마지막 회차만이 아니라 모든 대상 회차를 본다. 뒤 회차가 사양서를 읽지 못하면(inputFileId null) 그 회차의
    // 값에는 사양서 키워드가 없는데, 앞 회차의 성공으로 specInterpreted는 그대로 참이기 때문이다.
    // 대가로 판정 실패 회차 뒤에 다른 회차가 같은 곳을 풀어도, 어느 회차든 남겼던 키워드는 검토로 간다
    const customerTexts = [
      quote.requestText,
      quote.customerNote,
      ...items.flatMap((i) => [i.requestedMaterialText, i.requestedFinishText]),
      ...relevant.map((l) => l.inputText),
    ];
    const recordTexts = relevant.map((l) =>
      l.schemaValid ? JSON.stringify(withoutKeywordChecks(l.result)) : null,
    );
    const lists = {
      caution: rules.keywords,
      prohibited: rules.prohibited_keywords,
    };
    const results = relevant.map((l) => l.result);
    const flagged = quoteKeywords(
      customerTexts,
      recordTexts,
      lists,
      clearedKeys(results),
      recordedKeywords(results, lists),
    );
    const reasons: ReviewReason[] = [];
    if (flagged.some((k) => rules.keywords.includes(k)))
      reasons.push({ code: 'KEYWORD' });
    if (flagged.some((k) => rules.prohibited_keywords.includes(k)))
      reasons.push({ code: 'PROHIBITED_KEYWORD' });
    // 붙인 사양서는 읽었든 못 읽었든 운영자 확인 사유가 아니다(2차 QA 39, 11/14 결정).
    // 사양서는 조건을 채우는 데만 쓰고, 사양서 글은 금지 키워드 검사도 하지 않는다(2026-11-14 결정)
    return reasons;
  }

  private async manualPriceReasons(
    tx: Tx,
    quote: QuoteRow,
  ): Promise<ReviewReason[]> {
    if (quote.currentRevisionNo === null) return [];
    const manual = await tx
      .select({ id: s.quoteRevisionItems.id })
      .from(s.quoteRevisionItems)
      .innerJoin(
        s.quoteRevisions,
        eq(s.quoteRevisions.id, s.quoteRevisionItems.quoteRevisionId),
      )
      .where(
        and(
          eq(s.quoteRevisions.quoteId, quote.id),
          eq(s.quoteRevisions.revisionNo, quote.currentRevisionNo),
          eq(s.quoteRevisionItems.pricingSource, 'MANUAL'),
        ),
      )
      .limit(1);
    return manual.length ? [{ code: 'MANUAL_PRICE_CHANGE' }] : [];
  }

  private reviewItems(reasons: readonly ReviewReason[]) {
    return [
      ...new Set(
        reasons.flatMap((r) => (r.itemNo === undefined ? [] : [r.itemNo])),
      ),
    ].sort((a, b) => a - b);
  }
}
