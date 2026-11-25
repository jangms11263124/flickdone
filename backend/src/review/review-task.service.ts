import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, count, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { z } from 'zod';
import { lockActor, type AuthUser } from '../auth/auth.guard';
import { ApiError } from '../common/api-error';
import type { Tx } from '../common/idempotency.service';
import { uuidv7 } from '../common/uuid';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import {
  aiCallLogs,
  analysisJobs,
  dfmResults,
  finishes,
  materials,
  meshAnalyses,
  notifications,
  quoteItems,
  quoteRevisionItems,
  quoteRevisions,
  quotes,
  reviewTasks,
  uploadedFiles,
  users,
} from '../db/schema';
import { dfmEvaluationOptions } from '../dfm/dfm-check-setting';
import { readWallExcludedObservation } from '../dfm/wall-local-measurement';
import {
  readMeshErrors,
  reasonDetail,
  type ItemEvidence,
} from './review-evidence';
import {
  resolveQuoteAnalysis,
  type AnalysisCandidate,
  type ModelFile,
} from '../quotes/quote-analysis';
import {
  applyManualPrices,
  calculateQuoteResult,
} from '../quotes/quote-calculation';
import { notifyQuote } from '../quotes/quote-events';
import {
  DfmExplanationRunner,
  type DfmExplanationJob,
} from '../quotes/dfm-explanation.runner';
import { persistRevision } from '../quotes/quote-persistence';
import { QuoteRagService } from '../quotes/quote-rag.service';
import {
  activeQuotePolicy,
  analysisCandidates,
  computableAnalyses,
  dateOnly,
  findActiveQuotePolicy,
  quoteClock,
  quoteFiles,
  quoteItems as currentItems,
} from '../quotes/quote.repository';
import {
  fileProblem,
  firstFileProblem,
  type FileProblem,
} from '../files/file-errors';
import { readRagMatches } from '../quotes/quote-read';
import { QuoteService } from '../quotes/quote.service';
import { adjustedItems, manualPrices } from './review-adjust';
import type {
  AdjustInput,
  reviewTaskDetailResponseSchema,
  reviewTaskListQuerySchema,
} from './review-task.schema';

const APPROVE_FILE_MESSAGES: Record<FileProblem, string> = {
  FILE_DELETED: '원본이 삭제된 파일이 있어 승인할 수 없습니다',
  FILE_NOT_READY: '업로드가 끝나지 않은 파일이 있어 승인할 수 없습니다',
  FILE_INVALID: '읽을 수 없는 파일이 있어 승인할 수 없습니다',
};
const notFound = () =>
  new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', '검토 건을 찾을 수 없습니다');
const alreadyResolved = () =>
  new ApiError(
    HttpStatus.CONFLICT,
    'REVIEW_ALREADY_RESOLVED',
    '다른 운영자가 먼저 처리한 검토 건입니다',
  );
/** 결정 A2: 금지 키워드 견적은 운영자가 반려만 한다 (승인·조정 불가) */
function assertNotProhibited(reasons: { code: string }[]) {
  if (reasons.some((r) => r.code === 'PROHIBITED_KEYWORD'))
    throw new ApiError(
      HttpStatus.CONFLICT,
      'PROHIBITED_KEYWORD_REJECT_ONLY',
      '금지 키워드가 있는 견적은 반려만 할 수 있습니다',
    );
}
const iso = (d: Date | null) => d?.toISOString() ?? null;
const num = (v: string | null) => (v === null ? null : Number(v));
// 유효기간 = QUOTED가 된 시각 + 일수 × 24시간 (api.md 5장)
const validFor = (days: number) =>
  sql`now() + make_interval(hours => ${days * 24})`;
type OpenTask = {
  id: string;
  quoteId: string;
  quoteRevisionId: string;
  reasons: { code: string }[];
};
type AdjustmentMode = NonNullable<
  z.infer<
    typeof reviewTaskDetailResponseSchema
  >['items'][number]['adjustmentMode']
>;
/** 분석 중이면 ANALYZING, 엔진이 다 계산하면 ENGINE, 아니면 운영자가 직접 정하는 MANUAL */
function adjustmentModeOf(pending: boolean, complete: boolean): AdjustmentMode {
  if (pending) return 'ANALYZING';
  return complete ? 'ENGINE' : 'MANUAL';
}

/**
 * 견적 검토 큐 (docs/api.md 6장, docs/erd.md 4.14·4.15).
 * 처리(승인·조정·반려)는 견적 행을 먼저 잠근 뒤 검토 건이 OPEN일 때만 바꾼다 → 동시에 눌러도 한 명만 처리
 */
@Injectable()
export class ReviewTaskService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly quoteService: QuoteService,
    private readonly rag: QuoteRagService,
    private readonly explanations: DfmExplanationRunner,
  ) {}

  async list(q: z.infer<typeof reviewTaskListQuerySchema>) {
    const where = and(
      eq(reviewTasks.status, q.status),
      q.reason
        ? sql`${reviewTasks.reasons} @> ${JSON.stringify([{ code: q.reason }])}::jsonb`
        : undefined,
    );
    const [rows, [total]] = await Promise.all([
      this.db
        .select({
          taskId: reviewTasks.publicId,
          status: reviewTasks.status,
          reasons: reviewTasks.reasons,
          expectedReplyAt: reviewTasks.expectedReplyAt,
          createdAt: reviewTasks.createdAt,
          quoteNo: quotes.quoteNo,
          total: quoteRevisions.totalKrw,
        })
        .from(reviewTasks)
        .innerJoin(quotes, eq(quotes.id, reviewTasks.quoteId))
        .innerJoin(
          quoteRevisions,
          eq(quoteRevisions.id, reviewTasks.quoteRevisionId),
        )
        .where(where)
        // 고객이 회신을 기다리므로 먼저 들어온 건부터
        .orderBy(asc(reviewTasks.createdAt), asc(reviewTasks.id))
        .limit(q.size)
        .offset((q.page - 1) * q.size),
      this.db.select({ n: count() }).from(reviewTasks).where(where),
    ]);
    return {
      items: rows.map((r) => ({
        taskId: r.taskId,
        quoteNo: r.quoteNo,
        status: r.status,
        reasonCodes: [...new Set(r.reasons.map((x) => x.code))],
        reviewItemNos: [
          ...new Set(r.reasons.flatMap((x) => x.itemNo ?? [])),
        ].sort((a, b) => a - b),
        total: r.total,
        expectedReplyAt: iso(r.expectedReplyAt),
        createdAt: r.createdAt.toISOString(),
      })),
      page: q.page,
      size: q.size,
      total: total?.n ?? 0,
    };
  }

  /** 운영자가 승인·조정·반려를 판단할 근거 전체 (원가·마진·RAG·DFM·분석 오류·AI 호출) */
  async detail(taskId: string) {
    const customer = alias(users, 'customer');
    const spec = alias(uploadedFiles, 'review_spec');
    const [t] = await this.db
      .select({
        task: reviewTasks,
        quote: quotes,
        revision: quoteRevisions,
        customerId: customer.publicId,
        customerName: customer.name,
        customerEmail: customer.email,
        specFile: {
          fileId: spec.publicId,
          name: spec.originalName,
          format: spec.format,
          deletedAt: spec.deletedAt,
        },
      })
      .from(reviewTasks)
      .innerJoin(quotes, eq(quotes.id, reviewTasks.quoteId))
      .innerJoin(
        quoteRevisions,
        eq(quoteRevisions.id, reviewTasks.quoteRevisionId),
      )
      .leftJoin(customer, eq(customer.id, quotes.customerId))
      .leftJoin(
        spec,
        and(eq(spec.id, quotes.specFileId), eq(spec.kind, 'SPEC_DOC')),
      )
      .where(eq(reviewTasks.publicId, taskId));
    if (!t) throw notFound();
    const { task, quote, revision } = t;

    const items = await this.db
      .select({
        item: quoteRevisionItems,
        file: uploadedFiles,
        job: analysisJobs,
        measurementStatus: meshAnalyses.measurementStatus,
        meshErrors: meshAnalyses.meshErrors,
        repairStatus: meshAnalyses.repairStatus,
        hasSelfIntersection: meshAnalyses.hasSelfIntersection,
        hasEnclosedCavity: meshAnalyses.hasEnclosedCavity,
        pinSplit: meshAnalyses.pinSplit,
      })
      .from(quoteRevisionItems)
      .innerJoin(uploadedFiles, eq(uploadedFiles.id, quoteRevisionItems.fileId))
      .leftJoin(
        analysisJobs,
        eq(analysisJobs.id, uploadedFiles.currentAnalysisJobId),
      )
      // 계산에 쓴 분석 결과의 측정 근거. 판정에 쓰지 않는 표시용 (S15P31D110-427)
      .leftJoin(
        meshAnalyses,
        eq(meshAnalyses.id, quoteRevisionItems.meshAnalysisId),
      )
      .where(eq(quoteRevisionItems.quoteRevisionId, revision.id))
      .orderBy(asc(quoteRevisionItems.itemNo));
    const itemIds = items.map((r) => r.item.id);
    const [checks, matches, aiCalls, adjustments] = await Promise.all([
      this.db
        .select()
        .from(dfmResults)
        .where(inArray(dfmResults.quoteRevisionItemId, itemIds))
        .orderBy(asc(dfmResults.ruleCode)),
      readRagMatches(this.db, itemIds),
      this.db
        .select()
        .from(aiCallLogs)
        .where(eq(aiCallLogs.quoteId, quote.id))
        .orderBy(asc(aiCallLogs.createdAt)),
      task.status === 'OPEN' ? this.adjustmentStates(items) : null,
    ]);
    const checksOf = (itemId: string) =>
      checks
        .filter((c) => c.quoteRevisionItemId === itemId)
        .map((c) => ({
          ruleCode: c.ruleCode,
          verdict: c.verdict,
          measured: num(c.measuredValue),
          threshold: num(c.threshold),
          explanation: c.explanation,
          explanationSource: c.explanationSource,
        }));
    // 품목별 형상 근거: 응답 품목과 사유 근거 한 줄(reasons[].detail)이 같은 값을 쓴다 (S15P31D110-435)
    const evidence = new Map<number, ItemEvidence>(
      items.map(({ item: i, measurementStatus, meshErrors, ...analysis }) => [
        i.itemNo,
        {
          checks: checksOf(i.id),
          wallExcluded: readWallExcludedObservation(measurementStatus),
          meshErrors: readMeshErrors(meshErrors),
          hasAnalysis: i.meshAnalysisId !== null,
          repairStatus: analysis.repairStatus,
          measurementStatus,
          hasSelfIntersection: analysis.hasSelfIntersection,
          hasEnclosedCavity: analysis.hasEnclosedCavity,
          pinSplit: analysis.pinSplit,
        },
      ]),
    );

    return {
      taskId: task.publicId,
      status: task.status,
      reasons: task.reasons.map((reason) => {
        const detail = reasonDetail(
          reason.code,
          reason.itemNo === undefined ? undefined : evidence.get(reason.itemNo),
        );
        return detail === undefined ? reason : { ...reason, detail };
      }),
      expectedReplyAt: iso(task.expectedReplyAt),
      createdAt: task.createdAt.toISOString(),
      resolvedAt: iso(task.resolvedAt),
      resolutionNote: task.resolutionNote,
      rejectionReason: task.rejectionReason,
      quote: {
        quoteNo: quote.quoteNo,
        status: quote.status,
        customer:
          t.customerId && t.customerEmail
            ? {
                userId: t.customerId,
                name: t.customerName,
                email: t.customerEmail,
              }
            : null,
        requestText: quote.requestText,
        customerNote: quote.customerNote,
        specFile: t.specFile && {
          fileId: t.specFile.fileId,
          name: t.specFile.name,
          format: t.specFile.format,
          deleted: t.specFile.deletedAt !== null,
        },
        needsReview: quote.needsReview,
      },
      revision: {
        revisionNo: revision.revisionNo,
        createdByType: revision.createdByType,
        requestedDueDate:
          revision.requestedDueDate?.toISOString().slice(0, 10) ?? null,
      },
      items: items.map(({ item: i, file, job }) => ({
        itemNo: i.itemNo,
        file: {
          fileId: file.publicId,
          name: file.originalName,
          unit: file.unit,
          status: file.status,
          deleted: file.deletedAt !== null,
        },
        analysis: job && {
          status: job.status,
          failureReason: job.failureReason,
          error: job.lastError,
        },
        ...(adjustments?.get(i.itemNo) ?? {
          adjustmentMode: null,
          analysisUpdateAvailable: false,
        }),
        calcStatus: i.calcStatus,
        pricingSource: i.pricingSource,
        options: {
          materialCode: i.materialCode,
          layerHeightMm: num(i.layerHeightMm),
          quantity: i.quantity,
          finishCodes: i.finishCodes,
          orientation: i.orientation,
        },
        requestedMaterialText: i.requestedMaterialText,
        requestedFinishText: i.requestedFinishText,
        price:
          i.unitPriceKrw === null || i.lineTotalKrw === null
            ? null
            : {
                unitPrice: i.unitPriceKrw,
                quantityDiscountRate: num(i.quantityDiscountRate),
                lineFixedCost: i.lineFixedCostKrw,
                lineTotal: i.lineTotalKrw,
                materialCost: i.materialCostKrw,
                machineCost: i.machineCostKrw,
                finishCost: i.finishCostKrw,
                ragTimeFactor: num(i.ragTimeFactor),
                ragMaterialFactor: num(i.ragMaterialFactor),
                cost: i.costKrw,
                marginRate: num(i.marginRate),
                margin: i.marginKrw,
              },
        leadTimeBusinessDays: i.leadTimeBusinessDays,
        dfm: {
          verdict: i.dfmVerdict,
          checks: checksOf(i.id),
        },
        ragMatches: matches.get(i.id) ?? [],
        wallExcludedObservation: evidence.get(i.itemNo)?.wallExcluded ?? null,
        meshErrors: evidence.get(i.itemNo)?.meshErrors ?? null,
      })),
      summary: {
        itemsTotal: revision.itemsTotalKrw,
        total: revision.totalKrw,
        vat: revision.vatKrw,
        totalWithVat:
          revision.totalKrw === null || revision.vatKrw === null
            ? null
            : revision.totalKrw + revision.vatKrw,
        leadTimeBusinessDays: revision.leadTimeBusinessDays,
        dfmVerdict: revision.dfmVerdict,
      },
      aiCalls: aiCalls.map((a) => ({
        kind: a.kind,
        round: a.round,
        attemptNo: a.attemptNo,
        model: a.model,
        promptVersion: a.promptVersion,
        schemaValid: a.schemaValid,
        latencyMs: a.latencyMs,
        error: a.error,
        result: a.result,
        createdAt: a.createdAt.toISOString(),
      })),
    };
  }

  /** 기존 리비전과 별개로, 지금 조정에 사용할 수 있는 분석 결과를 읽는다. */
  private async adjustmentStates(
    items: {
      item: Pick<
        typeof quoteRevisionItems.$inferSelect,
        | 'quoteItemId'
        | 'itemNo'
        | 'materialCode'
        | 'meshAnalysisId'
        | 'outputMeshAnalysisId'
      >;
      file: ModelFile;
      job: AnalysisCandidate['job'] | null;
    }[],
  ) {
    const usable = items.filter(({ file }) => !fileProblem(file));
    const adjustments = new Map<
      number,
      { adjustmentMode: AdjustmentMode; analysisUpdateAvailable: boolean }
    >();
    if (!usable.length) return adjustments;
    const active = await findActiveQuotePolicy(this.db);
    if (!active?.policy.materials.some((material) => material.active))
      return adjustments;
    const candidates = await analysisCandidates(
      this.db,
      usable.map(({ file }) => file.id),
    );
    const options = await dfmEvaluationOptions(this.db);
    for (const { item, file, job } of usable) {
      const { selected, pending } = resolveQuoteAnalysis(
        active.policy,
        { ...item, id: item.quoteItemId },
        file,
        job,
        candidates,
        options,
      );
      const previousAnalysisId =
        item.outputMeshAnalysisId ?? item.meshAnalysisId;
      adjustments.set(item.itemNo, {
        adjustmentMode: adjustmentModeOf(pending, selected.complete),
        analysisUpdateAvailable:
          !pending &&
          selected.analysis !== null &&
          selected.analysis.id !== previousAnalysisId &&
          (file.unit !== 'INCH' || Boolean(selected.analysis.outputStorageKey)),
      });
    }
    return adjustments;
  }

  /** 승인 → 견적 QUOTED, 유효기간을 지금부터 다시 시작. 확인 순서: 금지 키워드 → 파일 → 가격 → 재질·후공정 활성 */
  async approve(actor: AuthUser, taskId: string, note?: string) {
    return this.db.transaction(async (tx) => {
      await lockActor(tx, actor);
      const task = await this.lockOpenTask(tx, taskId, true);
      assertNotProhibited(task.reasons);
      const items = await tx
        .select({
          itemNo: quoteRevisionItems.itemNo,
          materialCode: quoteRevisionItems.materialCode,
          finishCodes: quoteRevisionItems.finishCodes,
          unitPrice: quoteRevisionItems.unitPriceKrw,
          lineTotal: quoteRevisionItems.lineTotalKrw,
          file: uploadedFiles,
        })
        .from(quoteRevisionItems)
        .innerJoin(
          uploadedFiles,
          eq(uploadedFiles.id, quoteRevisionItems.fileId),
        )
        .where(eq(quoteRevisionItems.quoteRevisionId, task.quoteRevisionId))
        .orderBy(asc(quoteRevisionItems.itemNo));
      // 구매할 수 없는 확정 견적을 만들지 않는다 → 반려만 가능 (erd 4.14). 겹치면 erd 1.9 순서
      const problem = firstFileProblem(items, (i) => i.file);
      if (problem)
        throw new ApiError(
          problem.status,
          problem.code,
          APPROVE_FILE_MESSAGES[problem.code],
          { itemNo: problem.entry.itemNo },
        );
      const unpriced = items
        .filter((i) => i.unitPrice === null || i.lineTotal === null)
        .map((i) => i.itemNo);
      if (unpriced.length > 0)
        throw new ApiError(
          HttpStatus.CONFLICT,
          'QUOTE_PRICE_REQUIRED',
          '가격이 없는 품목이 있습니다. 조정하세요',
          { itemNos: unpriced },
        );
      const codes = (rows: { code: string }[]) =>
        new Set(rows.map((r) => r.code));
      const activeMaterials = codes(
        await tx
          .select({ code: materials.code })
          .from(materials)
          .where(eq(materials.active, true)),
      );
      const activeFinishes = codes(
        await tx
          .select({ code: finishes.code })
          .from(finishes)
          .where(eq(finishes.active, true)),
      );
      const inactive = items
        .filter(
          (i) =>
            !activeMaterials.has(i.materialCode ?? '') ||
            i.finishCodes.some((c) => !activeFinishes.has(c)),
        )
        .map((i) => i.itemNo);
      if (inactive.length > 0)
        throw new ApiError(
          HttpStatus.BAD_REQUEST,
          'VALIDATION_FAILED',
          '비활성화된 재질·후공정이 있는 품목이 있습니다. 조정하거나 반려하세요',
          { itemNos: inactive },
        );
      // 유효기간은 QUOTED가 되는 시각의 활성 정책 값 (확정·조정과 같은 출처, ERD 4.17)
      const { policy } = await activeQuotePolicy(tx);
      const days = policy.settings.PRICING.quote_validity_days;

      await this.resolve(tx, actor, task, {
        status: 'APPROVED',
        resolutionNote: note ?? null,
      });
      await this.notifyCustomer(tx, task, 'QUOTE_APPROVED');
      return this.setQuoteStatus(tx, taskId, 'APPROVED', task.quoteId, {
        status: 'QUOTED',
        expiresAt: validFor(days),
      });
    });
  }

  /**
   * 조정 → 운영자 리비전 1개를 만들고 견적 QUOTED (ERD 4.15). 금지 키워드 외의 검토 사유는 다시 보지 않는다(운영자가 판단).
   * 확인 순서: 금지 키워드 → 품목 번호·요청 원문 → 파일(삭제·INVALID) → 분석 중 → 옵션 → 품목별 수동 입력 → INCH 출력 파일
   */
  async adjust(actor: AuthUser, taskId: string, input: AdjustInput) {
    const [found] = await this.db
      .select({
        quoteId: reviewTasks.quoteId,
        status: reviewTasks.status,
        reasons: reviewTasks.reasons,
      })
      .from(reviewTasks)
      .where(eq(reviewTasks.publicId, taskId));
    if (!found) throw notFound();
    // 처리된 건은 요청 검증·임베딩 준비 전에 409 (최종 판정은 아래 잠금 안에서 다시)
    if (found.status !== 'OPEN') throw alreadyResolved();
    // 사유는 검토 건을 만들 때 정해지고 바뀌지 않아 여기서 한 번만 본다
    assertNotProhibited(found.reasons);
    // 계산할 품목의 형상 임베딩은 잠금 밖에서 먼저 만든다 (ERD 4.12)
    const analyses = await this.db.transaction(async (tx) =>
      computableAnalyses(
        tx,
        adjustedItems(await currentItems(tx, found.quoteId), input.items),
      ),
    );
    await this.rag.prepare(analyses);
    let explanation: DfmExplanationJob | undefined;
    const adjusted = await this.db.transaction(async (tx) => {
      await lockActor(tx, actor);
      const task = await this.lockOpenTask(tx, taskId, true);
      const [quote] = await tx
        .select()
        .from(quotes)
        .where(eq(quotes.id, task.quoteId));
      if (!quote) throw new Error('검토 건의 견적이 없습니다.');
      // 검토 중에는 고객이 품목을 못 바꾸므로 지금 품목 = 검토 대상 리비전의 품목 (파일은 위에서 잠금)
      const items = adjustedItems(
        await currentItems(tx, quote.id),
        input.items,
      );
      const files = await quoteFiles(
        tx,
        items.map((i) => i.fileId),
      );
      const { id: policyId, policy } = await activeQuotePolicy(tx);
      const clock = await quoteClock(tx);
      const entries = await this.quoteService.measurements(
        tx,
        quote,
        policy,
        items,
        files,
      );
      const prices = manualPrices(entries, input.items);
      const requestedDueDate = dateOnly(quote.requestedDueDate);
      const calculation = applyManualPrices(
        policy,
        clock.date,
        calculateQuoteResult(
          policy,
          clock.date,
          requestedDueDate,
          entries,
          false,
          [],
        ),
        prices,
      );
      if (calculation.summary.partial)
        throw new Error('조정 결과에 가격 없는 품목이 남았습니다.');
      const saved = await persistRevision(
        tx,
        quote,
        { type: 'OPERATOR', id: actor.id, changeReason: input.reason },
        { policyId, policy, calculation, requestedDueDate, now: clock.now },
      );
      const { revisionNo } = saved;
      explanation = saved.explanation;
      // 작업용 품목도 운영자 옵션으로 → 고객의 다음 미리보기·옵션 변경이 조정된 옵션에서 시작한다
      for (const item of items)
        if (input.items.some((a) => a.itemNo === item.itemNo && a.options))
          await tx
            .update(quoteItems)
            .set({
              materialCode: item.materialCode,
              quantity: item.quantity,
              finishCodes: item.finishCodes,
              layerHeightMm: item.layerHeightMm,
              requestedMaterialText: null,
              requestedFinishText: null,
            })
            .where(eq(quoteItems.id, item.id));
      await this.resolve(tx, actor, task, {
        status: 'ADJUSTED',
        resolutionNote: input.note ?? null,
      });
      await this.notifyCustomer(tx, task, 'QUOTE_ADJUSTED', revisionNo);
      return this.setQuoteStatus(tx, taskId, 'ADJUSTED', quote.id, {
        status: 'QUOTED',
        currentRevisionNo: revisionNo,
        expiresAt: validFor(policy.settings.PRICING.quote_validity_days),
      });
    });
    // 조정한 리비전도 고객이 보는 견적이라 커밋 뒤 같은 DFM 설명을 만든다
    this.explanations.start(explanation);
    return adjusted;
  }

  /** 반려 → 견적 REJECTED로 끝. 파일 상태와 상관없이 할 수 있다 */
  async reject(actor: AuthUser, taskId: string, reason: string, note?: string) {
    return this.db.transaction(async (tx) => {
      await lockActor(tx, actor);
      const task = await this.lockOpenTask(tx, taskId, false);
      await this.resolve(tx, actor, task, {
        status: 'REJECTED',
        rejectionReason: reason,
        resolutionNote: note ?? null,
      });
      await this.notifyCustomer(tx, task, 'QUOTE_REJECTED');
      return this.setQuoteStatus(tx, taskId, 'REJECTED', task.quoteId, {
        status: 'REJECTED',
      });
    });
  }

  /**
   * 잠금 순서 (erd 1장): 파일(승인·조정만, 공유) → 견적(배타) → 검토 건.
   * 처리는 모두 견적 행을 잠근 뒤 하므로, 잠근 다음 읽은 검토 건 상태가 최종이다
   */
  private async lockOpenTask(
    tx: Tx,
    taskId: string,
    lockFiles: boolean,
  ): Promise<OpenTask> {
    const [found] = await tx
      .select({
        quoteId: reviewTasks.quoteId,
        quoteRevisionId: reviewTasks.quoteRevisionId,
      })
      .from(reviewTasks)
      .where(eq(reviewTasks.publicId, taskId));
    if (!found) throw notFound();
    if (lockFiles)
      await tx
        .select({ id: uploadedFiles.id })
        .from(uploadedFiles)
        .where(
          inArray(
            uploadedFiles.id,
            tx
              .select({ id: quoteRevisionItems.fileId })
              .from(quoteRevisionItems)
              .where(
                eq(quoteRevisionItems.quoteRevisionId, found.quoteRevisionId),
              ),
          ),
        )
        .orderBy(asc(uploadedFiles.id))
        .for('share');
    await tx
      .select({ id: quotes.id })
      .from(quotes)
      .where(eq(quotes.id, found.quoteId))
      .for('update');
    const [task] = await tx
      .select({
        id: reviewTasks.id,
        status: reviewTasks.status,
        reasons: reviewTasks.reasons,
      })
      .from(reviewTasks)
      .where(eq(reviewTasks.publicId, taskId));
    if (task?.status !== 'OPEN') throw alreadyResolved();
    return { ...found, id: task.id, reasons: task.reasons };
  }

  private async resolve(
    tx: Tx,
    actor: AuthUser,
    task: OpenTask,
    fields: Pick<
      typeof reviewTasks.$inferInsert,
      'status' | 'resolutionNote' | 'rejectionReason'
    >,
  ) {
    const [done] = await tx
      .update(reviewTasks)
      .set({ ...fields, resolvedBy: actor.id, resolvedAt: sql`now()` })
      .where(and(eq(reviewTasks.id, task.id), eq(reviewTasks.status, 'OPEN')))
      .returning({ id: reviewTasks.id });
    if (!done) throw alreadyResolved();
  }

  /**
   * 검토 결과 이메일 알림을 같은 트랜잭션에 PENDING으로 만든다. 발송은 NotificationSender (ERD 7.4).
   * 키의 리비전 번호로 메일 금액을 읽으므로 조정은 새 리비전 번호를 넘긴다
   */
  private async notifyCustomer(
    tx: Tx,
    task: OpenTask,
    template: 'QUOTE_APPROVED' | 'QUOTE_ADJUSTED' | 'QUOTE_REJECTED',
    revisionNo?: number,
  ) {
    const [target] = await tx
      .select({
        userId: users.id,
        email: users.email,
        revisionNo: quoteRevisions.revisionNo,
      })
      .from(quoteRevisions)
      .innerJoin(quotes, eq(quotes.id, quoteRevisions.quoteId))
      .innerJoin(users, eq(users.id, quotes.customerId))
      .where(eq(quoteRevisions.id, task.quoteRevisionId));
    // 비회원은 검토 단계 전에 로그인해야 해서 고객이 늘 있다 (api.md 5장). 없으면 알림을 조용히 빼지 않고 실패시킨다
    if (!target) throw new Error('검토 견적의 고객 정보를 찾을 수 없습니다.');
    // 같은 리비전은 다시 검토되지 않는다(검토 건은 OPEN일 때 한 번만 처리, 조정은 새 리비전) → 키가 겹치면 버그라 실패시킨다
    await tx.insert(notifications).values({
      id: uuidv7(),
      userId: target.userId,
      quoteId: task.quoteId,
      channel: 'EMAIL',
      template,
      recipientEmail: target.email,
      dedupeKey: `QUOTE_REVIEWED:${task.quoteId}:${revisionNo ?? target.revisionNo}`,
      status: 'PENDING',
    });
  }

  /** 검토 결과로 견적 상태를 바꾸고 화면 신호를 남긴 뒤 응답을 만든다 (신호는 커밋될 때 전달) */
  private async setQuoteStatus(
    tx: Tx,
    taskId: string,
    status: 'APPROVED' | 'ADJUSTED' | 'REJECTED',
    quoteId: string,
    set: {
      status: 'QUOTED' | 'REJECTED';
      expiresAt?: SQL;
      currentRevisionNo?: number;
    },
  ) {
    const [quote] = await tx
      .update(quotes)
      .set({ ...set, updatedAt: sql`now()` })
      .where(eq(quotes.id, quoteId))
      .returning({
        quoteNo: quotes.quoteNo,
        status: quotes.status,
        expiresAt: quotes.expiresAt,
      });
    if (!quote) throw new Error('검토 건의 견적이 없습니다.');
    await notifyQuote(tx, quote.quoteNo);
    return {
      taskId,
      status,
      quote: { ...quote, expiresAt: iso(quote.expiresAt) },
    };
  }
}
