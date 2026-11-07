import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Request } from 'express';
import { QuoteIntakeService } from '../ai/quote-intake.service';
import { RateLimitService } from '../auth/rate-limit.service';
import { ApiError } from '../common/api-error';
import { IdempotencyService, type Tx } from '../common/idempotency.service';
import { parseBody } from '../common/validation';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { PgListener } from '../db/pg-listener';
import * as s from '../db/schema';
import {
  issuedQuote,
  loadMasterNames,
  quoteCodes,
  quoteDocument,
  supplierFromEnv,
} from '../documents/business-documents';
import { renderPdf } from '../documents/pdf-renderer';
import type { PolicySnapshot } from '../policy/policy.schema';
import { QuoteAccess, type QuoteActor } from './quote-access';
import { quoteEventStream } from './quote-events';
import {
  selectQuoteAnalysis,
  type QuoteItem,
  type ModelFile,
} from './quote-analysis';
import {
  calculateQuoteResult,
  PREVIEW_REVIEW_NOTICE,
  validateQuoteOptions,
  type CalculationItem,
  type ReviewReason,
} from './quote-calculation';
import { QuoteRagService } from './quote-rag.service';
import {
  analysisCandidates,
  assertEditable,
  activeQuotePolicy,
  computableAnalyses,
  dateOnly,
  quoteClock,
  quoteFiles,
  quoteItems,
  type QuoteRow,
} from './quote.repository';
import { quotedPastExpiry } from './quote-expiry-rule';
import {
  estimateSchema,
  finalizeSchema,
  quoteListQuerySchema,
  quoteListResponseSchema,
  type EstimateCommand,
} from './quote.schema';
import { persistQuote } from './quote-persistence';
import { readFinalizedQuote } from './quote-read';

const PRICED = new Set<QuoteRow['status']>(['QUOTED', 'ACCEPTED', 'EXPIRED']);
// 만료 작업(ERD 4.17)이 아직 돌지 않았어도 기한이 지난 QUOTED는 EXPIRED로 보여 준다
const LISTED_STATUS = sql<
  QuoteRow['status']
>`CASE WHEN ${quotedPastExpiry} THEN 'EXPIRED'::quote_status ELSE ${s.quotes.status} END`;
const normalized = (text: string) =>
  text.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, '');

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
  ) {}

  private async prepare(actor: QuoteActor, quoteNo: string, limited = false) {
    const rows = await this.db.transaction(async (tx) => {
      await this.access.lock(tx, actor);
      const quote = await this.access.owned(tx, actor, quoteNo);
      if (quote.status !== 'DRAFT' && quote.status !== 'QUOTED') return [];
      return computableAnalyses(tx, await quoteItems(tx, quote.id));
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
      const context = await this.context(tx, actor, quoteNo, input, false);
      const { calculation } = context;
      const notice =
        PREVIEW_REVIEW_NOTICE[
          context.quote.status === 'QUOTED' ? 'QUOTED' : 'DRAFT'
        ];
      return {
        currency: 'KRW' as const,
        items: calculation.items.map((i) => i.response),
        summary: calculation.summary,
        reviewRequired: calculation.reasons.length > 0,
        reviewItemNos: this.reviewItems(calculation.reasons),
        reviewNotice: calculation.reasons.length ? notice : null,
      };
    });
  }

  async finalize(request: Request, quoteNo: string, body: unknown) {
    const actor = await this.access.authenticate(request);
    await this.prepare(actor, quoteNo);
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
      async (tx) => {
        const input = parseBody(finalizeSchema, body);
        const context = await this.context(tx, actor, quoteNo, input, true);
        if (actor.kind === 'GUEST' && context.calculation.reasons.length)
          throw new ApiError(
            401,
            'LOGIN_REQUIRED',
            '운영자 검토를 위해 로그인해 주세요',
            { reason: 'REVIEW_REQUIRED' },
          );
        const updated = await persistQuote(tx, context.quote, actor, {
          ...context,
          businessStart: this.config.get<number>(
            'REVIEW_BUSINESS_START_HOUR',
            9,
          ),
          businessEnd: this.config.get<number>('REVIEW_BUSINESS_END_HOUR', 18),
        });
        return { status: 201, body: await readFinalizedQuote(tx, updated) };
      },
    );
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
          total: s.quoteRevisions.totalKrw,
          vat: s.quoteRevisions.vatKrw,
          expiresAt: s.quotes.expiresAt,
          createdAt: s.quotes.createdAt,
        })
        .from(s.quotes)
        .leftJoin(
          s.quoteRevisions,
          and(
            eq(s.quoteRevisions.quoteId, s.quotes.id),
            eq(s.quoteRevisions.revisionNo, s.quotes.currentRevisionNo),
          ),
        )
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
    const actor = await this.access.authenticate(request, true);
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
      if (actor.kind !== 'STAFF') return null;
      const items = await quoteItems(tx, quote.id);
      const files = await quoteFiles(
        tx,
        items.map((i) => i.fileId),
      );
      return {
        quoteNo,
        status: stable.status,
        requestText: stable.requestText,
        customerNote: stable.customerNote,
        requestedDueDate: dateOnly(stable.requestedDueDate),
        needsReview: stable.needsReview,
        baseVersion: createHash('sha256')
          .update(JSON.stringify({ quote: stable.updatedAt, items }))
          .digest('hex'),
        items: items.map((i) => ({
          itemNo: i.itemNo,
          file: {
            fileId: files.find((f) => f.id === i.fileId)!.publicId,
            name: files.find((f) => f.id === i.fileId)!.originalName ?? '',
          },
          options: {
            materialCode: i.materialCode,
            quantity: i.quantity,
            finishCodes: i.finishCodes,
            layerHeightMm:
              i.layerHeightMm === null ? null : Number(i.layerHeightMm),
          },
        })),
      };
    });
    return result ?? this.intake.get(request, quoteNo);
  }

  /** 견적서 PDF (P1). 권한은 상세 조회와 같고, 직원이 받아도 고객용 값만 그린다 */
  async pdf(request: Request, quoteNo: string) {
    const quote = issuedQuote(await this.get(request, quoteNo));
    const codes = quoteCodes(quote);
    const names = await loadMasterNames(
      this.db,
      codes.materials,
      codes.finishes,
    );
    // 받는 분 = 견적 소유 회원의 이름 (get이 소유·권한을 이미 확인했다). 비회원 견적은 행이 없다
    const [owner] = await this.db
      .select({ name: s.users.name })
      .from(s.quotes)
      .innerJoin(s.users, eq(s.users.id, s.quotes.customerId))
      .where(eq(s.quotes.quoteNo, quote.quoteNo));
    return {
      fileName: `quote-${quote.quoteNo}-r${quote.revisionNo}.pdf`,
      body: await renderPdf(
        quoteDocument(quote, names, new Date(), {
          supplier: supplierFromEnv(this.config),
          recipient: owner?.name ?? null,
        }),
      ),
    };
  }

  private async context(
    tx: Tx,
    actor: QuoteActor,
    quoteNo: string,
    input: EstimateCommand,
    finalize: boolean,
  ) {
    await this.access.lock(tx, actor);
    const initial = await this.access.owned(tx, actor, quoteNo);
    const before = await quoteItems(tx, initial.id);
    const files = await quoteFiles(
      tx,
      [
        ...before.map((i) => i.fileId),
        ...(initial.specFileId ? [initial.specFileId] : []),
      ],
      true,
    );
    const quote = await this.access.owned(tx, actor, quoteNo, true);
    const clock = await quoteClock(tx);
    assertEditable(quote, clock.now, finalize);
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
    const { id: policyId, policy } = await activeQuotePolicy(tx);
    const patched = this.previewOptions(items, input);
    const entries = await this.measurements(
      tx,
      quote,
      policy,
      patched,
      files,
      !finalize,
    );
    const extra = await this.reviewReasons(
      tx,
      quote,
      policy.settings.REVIEW,
      patched,
    );
    const requestedDueDate =
      input.requestedDueDate === undefined
        ? dateOnly(quote.requestedDueDate)
        : input.requestedDueDate;
    const calculation = calculateQuoteResult(
      policy,
      clock.date,
      requestedDueDate,
      entries,
      quote.status === 'DRAFT' && quote.needsReview,
      extra,
      !finalize,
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
    const entries = items.map((item) =>
      this.measurement(quote, policy, item, files, jobs, candidates),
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

  /** 품목 하나: 파일 확인 → 계산에 쓸 분석 선택 (measurements) */
  private measurement(
    quote: QuoteRow,
    policy: PolicySnapshot,
    item: QuoteItem,
    files: ModelFile[],
    jobs: (typeof s.analysisJobs.$inferSelect)[],
    candidates: Awaited<ReturnType<typeof analysisCandidates>>,
  ): CalculationItem {
    const file = files.find((f) => f.id === item.fileId)!;
    this.validateFile(file, quote, item.itemNo);
    const material = policy.materials.find(
      (m) => m.active && m.code === item.materialCode,
    );
    // 재질 미확정이면 완료 여부만 검사하고 임의 재질의 DFM 결과는 공개·저장하지 않는다.
    const supported =
      material?.code ?? policy.materials.find((m) => m.active)?.code;
    if (!supported)
      throw new ApiError(503, 'POLICY_UNAVAILABLE', '활성 재질이 없습니다');
    const selected = selectQuoteAnalysis(
      policy,
      { ...item, materialCode: supported },
      file,
      candidates,
    );
    const job =
      jobs.find((j) => j.id === file.currentAnalysisJobId) ??
      candidates.find((c) => c.job.fileId === file.id)?.job;
    const analysisPending =
      !selected.complete &&
      (!job || job.status === 'QUEUED' || job.status === 'RUNNING');
    return {
      item,
      file,
      analysis: selected.analysis,
      analysisComplete: selected.complete,
      // 분석 중이면 이전 시도의 DFM 판정을 보여 주지 않는다.
      dfm: material && !analysisPending ? selected.dfm : null,
      analysisStatus: job?.status ?? (analysisPending ? 'QUEUED' : null),
      analysisPending,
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

  private validateFile(
    file: typeof s.uploadedFiles.$inferSelect,
    quote: QuoteRow,
    itemNo: number,
  ) {
    if (
      file.ownerId !== quote.customerId ||
      file.guestSessionId !== quote.guestSessionId ||
      file.kind !== 'MODEL'
    )
      throw new ApiError(404, 'NOT_FOUND', '품목 파일을 찾을 수 없습니다', {
        itemNo,
      });
    if (
      file.deletedAt ||
      file.purgedAt ||
      (file.status === 'UPLOADED' && !file.storageKey)
    )
      throw new ApiError(
        410,
        'FILE_DELETED',
        '원본 파일을 사용할 수 없습니다',
        { itemNo },
      );
    if (file.status === 'UPLOADING')
      throw new ApiError(409, 'FILE_NOT_READY', '파일 업로드를 완료해 주세요', {
        itemNo,
      });
    if (file.status === 'INVALID')
      throw new ApiError(422, 'FILE_INVALID', '파일을 다시 업로드해 주세요', {
        itemNo,
      });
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
    const text = normalized(
      [
        quote.requestText,
        quote.customerNote,
        ...items.flatMap((i) => [
          i.requestedMaterialText,
          i.requestedFinishText,
        ]),
        ...relevant.flatMap((l) => [
          l.inputText,
          l.schemaValid ? JSON.stringify(l.result) : null,
        ]),
      ]
        .filter(Boolean)
        .join('\n'),
    );
    const reasons: ReviewReason[] = [];
    if (rules.keywords.some((k) => text.includes(normalized(k))))
      reasons.push({ code: 'KEYWORD' });
    if (rules.prohibited_keywords.some((k) => text.includes(normalized(k))))
      reasons.push({ code: 'PROHIBITED_KEYWORD' });
    if (
      quote.specFileId &&
      !logs.some((l) => l.inputFileId === quote.specFileId && l.schemaValid)
    )
      reasons.push({ code: 'KEYWORD' });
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
