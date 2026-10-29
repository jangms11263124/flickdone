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
  notifications,
  policySettings,
  printHistory,
  quoteRevisionItems,
  quoteRevisions,
  quotes,
  ragMatches,
  reviewTasks,
  uploadedFiles,
  users,
} from '../db/schema';
import { settingSchemas } from '../policy/policy.schema';
import { notifyQuote } from '../quotes/quote-events';
import type { reviewTaskListQuerySchema } from './review-task.schema';

const notFound = () =>
  new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', '검토 건을 찾을 수 없습니다');
const alreadyResolved = () =>
  new ApiError(
    HttpStatus.CONFLICT,
    'REVIEW_ALREADY_RESOLVED',
    '다른 운영자가 먼저 처리한 검토 건입니다',
  );
const iso = (d: Date | null) => d?.toISOString() ?? null;
const num = (v: string | null) => (v === null ? null : Number(v));
type OpenTask = { id: string; quoteId: string; quoteRevisionId: string };

/**
 * 견적 검토 큐 (docs/api.md 6장, docs/erd.md 4.14). 조정(adjust)은 품목 재계산에 RAG 검색·DFM 판정이 필요해 아직 없음.
 * 처리(승인·반려)는 견적 행을 먼저 잠근 뒤 검토 건이 OPEN일 때만 바꾼다 → 동시에 눌러도 한 명만 처리
 */
@Injectable()
export class ReviewTaskService {
  constructor(@Inject(DRIZZLE) private readonly db: Db) {}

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
    const [t] = await this.db
      .select({
        task: reviewTasks,
        quote: quotes,
        revision: quoteRevisions,
        customerId: customer.publicId,
        customerName: customer.name,
        customerEmail: customer.email,
        customerCompany: customer.companyName,
      })
      .from(reviewTasks)
      .innerJoin(quotes, eq(quotes.id, reviewTasks.quoteId))
      .innerJoin(
        quoteRevisions,
        eq(quoteRevisions.id, reviewTasks.quoteRevisionId),
      )
      .leftJoin(customer, eq(customer.id, quotes.customerId))
      .where(eq(reviewTasks.publicId, taskId));
    if (!t) throw notFound();
    const { task, quote, revision } = t;

    const items = await this.db
      .select({
        item: quoteRevisionItems,
        file: uploadedFiles,
        job: analysisJobs,
      })
      .from(quoteRevisionItems)
      .innerJoin(uploadedFiles, eq(uploadedFiles.id, quoteRevisionItems.fileId))
      .leftJoin(
        analysisJobs,
        eq(analysisJobs.id, uploadedFiles.currentAnalysisJobId),
      )
      .where(eq(quoteRevisionItems.quoteRevisionId, revision.id))
      .orderBy(asc(quoteRevisionItems.itemNo));
    const itemIds = items.map((r) => r.item.id);
    const [checks, matches, aiCalls] = await Promise.all([
      this.db
        .select()
        .from(dfmResults)
        .where(inArray(dfmResults.quoteRevisionItemId, itemIds))
        .orderBy(asc(dfmResults.ruleCode)),
      this.db
        .select({ match: ragMatches, historyNo: printHistory.historyNo })
        .from(ragMatches)
        .innerJoin(printHistory, eq(printHistory.id, ragMatches.printHistoryId))
        .where(inArray(ragMatches.quoteRevisionItemId, itemIds))
        .orderBy(asc(ragMatches.rank)),
      this.db
        .select()
        .from(aiCallLogs)
        .where(eq(aiCallLogs.quoteId, quote.id))
        .orderBy(asc(aiCallLogs.createdAt)),
    ]);

    return {
      taskId: task.publicId,
      status: task.status,
      reasons: task.reasons,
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
                companyName: t.customerCompany,
              }
            : null,
        requestText: quote.requestText,
        customerNote: quote.customerNote,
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
          checks: checks
            .filter((c) => c.quoteRevisionItemId === i.id)
            .map((c) => ({
              ruleCode: c.ruleCode,
              verdict: c.verdict,
              measured: num(c.measuredValue),
              threshold: num(c.threshold),
              explanation: c.explanation,
            })),
        },
        ragMatches: matches
          .filter(({ match }) => match.quoteRevisionItemId === i.id)
          .map(({ match: m, historyNo }) => ({
            historyNo,
            rank: m.rank,
            similarity: Number(m.similarity),
            timeRatio: Number(m.timeRatio),
            materialRatio: Number(m.materialRatio),
            excluded: m.excluded,
          })),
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

  /** 승인 → 견적 QUOTED, 유효기간을 지금부터 다시 시작. 품목 확인 순서: 파일 → 가격 → 재질·후공정 활성 */
  async approve(actor: AuthUser, taskId: string, note?: string) {
    return this.db.transaction(async (tx) => {
      await lockActor(tx, actor);
      const task = await this.lockOpenTask(tx, taskId, true);
      const items = await tx
        .select({
          itemNo: quoteRevisionItems.itemNo,
          materialCode: quoteRevisionItems.materialCode,
          finishCodes: quoteRevisionItems.finishCodes,
          unitPrice: quoteRevisionItems.unitPriceKrw,
          lineTotal: quoteRevisionItems.lineTotalKrw,
          fileStatus: uploadedFiles.status,
          fileDeletedAt: uploadedFiles.deletedAt,
        })
        .from(quoteRevisionItems)
        .innerJoin(
          uploadedFiles,
          eq(uploadedFiles.id, quoteRevisionItems.fileId),
        )
        .where(eq(quoteRevisionItems.quoteRevisionId, task.quoteRevisionId))
        .orderBy(asc(quoteRevisionItems.itemNo));
      // 구매할 수 없는 확정 견적을 만들지 않는다 → 반려만 가능 (erd 4.14). 삭제를 먼저 본다 (erd 1.9)
      for (const i of items) {
        if (i.fileDeletedAt)
          throw new ApiError(
            HttpStatus.GONE,
            'FILE_DELETED',
            '원본이 삭제된 파일이 있어 승인할 수 없습니다',
            { itemNo: i.itemNo },
          );
        if (i.fileStatus === 'INVALID')
          throw new ApiError(
            HttpStatus.UNPROCESSABLE_ENTITY,
            'FILE_INVALID',
            '읽을 수 없는 파일이 있어 승인할 수 없습니다',
            { itemNo: i.itemNo },
          );
      }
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
      const [pricing] = await tx
        .select({ value: policySettings.value })
        .from(policySettings)
        .where(eq(policySettings.key, 'PRICING'));
      const days = settingSchemas.PRICING.parse(
        pricing?.value,
      ).quote_validity_days;

      await this.resolve(tx, actor, task, {
        status: 'APPROVED',
        resolutionNote: note ?? null,
      });
      await this.notifyCustomer(tx, task, 'QUOTE_APPROVED');
      // 유효기간 = QUOTED가 된 시각 + 일수 × 24시간 (api.md 5장)
      return this.setQuoteStatus(tx, taskId, 'APPROVED', task.quoteId, {
        status: 'QUOTED',
        expiresAt: sql`now() + make_interval(hours => ${days * 24})`,
      });
    });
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
   * 잠금 순서 (erd 1장): 파일(승인만, 공유) → 견적(배타) → 검토 건.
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
      })
      .from(reviewTasks)
      .where(eq(reviewTasks.publicId, taskId));
    if (task?.status !== 'OPEN') throw alreadyResolved();
    return { ...found, id: task.id };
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

  /** 검토 결과 이메일 알림을 같은 트랜잭션에 PENDING으로 만든다. 발송은 NotificationSender (ERD 7.4) */
  private async notifyCustomer(
    tx: Tx,
    task: OpenTask,
    template: 'QUOTE_APPROVED' | 'QUOTE_REJECTED',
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
      dedupeKey: `QUOTE_REVIEWED:${task.quoteId}:${target.revisionNo}`,
      status: 'PENDING',
    });
  }

  /** 검토 결과로 견적 상태를 바꾸고 화면 신호를 남긴 뒤 응답을 만든다 (신호는 커밋될 때 전달) */
  private async setQuoteStatus(
    tx: Tx,
    taskId: string,
    status: 'APPROVED' | 'REJECTED',
    quoteId: string,
    set: { status: 'QUOTED' | 'REJECTED'; expiresAt?: SQL },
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
