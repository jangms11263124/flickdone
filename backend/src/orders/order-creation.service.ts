import { assertActiveActor } from '../auth/auth.guard';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Db } from '../db/drizzle.module';
import { DRIZZLE } from '../db/drizzle.module';
import type { Request } from 'express';
import { ApiError } from '../common/api-error';
import { retryOnceOnDeadlock } from '../common/deadlock';
import { IdempotencyService } from '../common/idempotency.service';
import type { IdempotentResponse, Tx } from '../common/idempotency.service';
import { parseBody } from '../common/validation';
import { uuidv7 as uuidV7 } from '../common/uuid';
import { OrderAuthentication } from './order-authentication';
import type { OrderActor } from './order-authentication';
import {
  orderCreationSchema,
  orderQuoteTargetSchema,
} from './order-creation.schema';
import type { CreateOrderCommand, OrderCreated } from './order-creation.schema';
import {
  resolveProductionFile,
  unitConversionRequired,
} from './production-file';
import {
  dailySequences,
  dfmResults,
  meshAnalyses,
  notifications,
  orderItems,
  orders,
  orderStatusEvents,
  pricingPolicies,
  quoteRevisionItems,
  quoteRevisions,
  quotes,
  uploadedFiles,
  users,
} from '../db/schema';
import { policySnapshotSchema } from '../policy/policy.schema';
import { minimumOrder } from '../pricing/minimum-order';
import {
  calendarHolidays,
  PAYMENT_DUE_BUSINESS_DAYS,
} from './business-calendar';
import { isQuoteExpired } from '../quotes/quote-expiry-rule';
import { firstFileProblem } from '../files/file-errors';

export type { OrderCreated } from './order-creation.schema';

type Revision = typeof quoteRevisions.$inferSelect;
type RevisionItem = typeof quoteRevisionItems.$inferSelect;
type UploadedFile = typeof uploadedFiles.$inferSelect;
type MeshAnalysis = typeof meshAnalyses.$inferSelect;

// 기존 문자열 정렬 순서를 보존하고 실행 환경의 로케일에 의존하지 않는다.
function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/** 품목 파일 전체: 남의 파일·3D가 아님 404 → 파일 상태(ERD 1.9 순서, 같은 종류면 앞 품목) → 출력 파일(단위 변환) */
function assertFilesCanBeOrdered(
  items: RevisionItem[],
  files: Map<string, UploadedFile>,
  outputs: Map<string, MeshAnalysis>,
  customerId: string,
): void {
  const entries = items.map((item) => {
    const file = files.get(item.fileId);
    if (file?.ownerId !== customerId || file.kind !== 'MODEL')
      fail(404, 'NOT_FOUND');
    return { item, file };
  });
  const problem = firstFileProblem(entries, (entry) => entry.file);
  if (problem)
    fail(problem.status, problem.code, { itemNo: problem.entry.item.itemNo });
  for (const { item, file } of entries) {
    // 원본 없음은 위 판정이 FILE_DELETED로 막는다
    if (!file.storageKey) throw new Error('확인한 파일의 원본 키가 없습니다.');
    const output = item.outputMeshAnalysisId
      ? outputs.get(item.outputMeshAnalysisId)
      : undefined;
    if (
      !resolveProductionFile({
        unit: file.unit,
        storageKey: file.storageKey,
        outputStorageKey: output?.outputStorageKey,
      })
    )
      throw unitConversionRequired({ itemNo: item.itemNo });
  }
}

function fail(
  status: HttpStatus,
  code: string,
  details: Record<string, unknown> = {},
): never {
  const messages: Record<string, string> = {
    UNAUTHORIZED: '인증이 필요합니다',
    FORBIDDEN: '고객만 주문할 수 있습니다',
    NOT_FOUND: '견적 또는 파일을 찾을 수 없습니다',
    QUOTE_EXPIRED: '견적의 주문 기한이 지났습니다',
    QUOTE_NOT_PURCHASABLE: '구매할 수 없는 견적입니다',
    QUOTE_REVISION_CHANGED: '최신 견적을 다시 확인해 주세요',
    FILE_DELETED: '주문에 사용할 파일이 삭제되었습니다',
    FILE_NOT_READY: '업로드가 끝나지 않은 파일이 있습니다',
    FILE_INVALID: '주문에 사용할 수 없는 파일입니다',
    MINIMUM_ORDER_NOT_MET: '최소 주문 금액(부가세 포함)에 미달합니다',
    DFM_WARN_NOT_ACKNOWLEDGED: '제작 경고를 확인하고 동의해 주세요',
  };
  throw new ApiError(status, code, messages[code] ?? code, details);
}

function present<T>(value: T | null | undefined): T {
  // 확정 스냅샷 불완전은 고객 입력 400이 아니라 공통 필터의 서버 오류로 처리한다.
  if (value === null || value === undefined)
    throw new Error('확정 견적 스냅샷의 필수 값이 없습니다.');
  return value;
}

function money(value: number | null): number {
  const n = present(value);
  if (!Number.isSafeInteger(n) || n < 0)
    throw new Error('확정 금액이 안전한 정수 범위를 벗어났습니다.');
  return n;
}

function dateOnly(value: Date): string {
  return value.toISOString().slice(0, 10);
}

/** 05-3 받는 분·배송지와 동의 (S15P31D110-287). 배송 정보가 있으면 본문 검증이 동의(true)를 이미 확인했다 */
function shippingColumns(command: CreateOrderCommand, now: Date) {
  const { shipping, consents } = command;
  return {
    recipientName: shipping?.recipientName ?? null,
    recipientPhone: shipping?.phone ?? null,
    shippingPostalCode: shipping?.postalCode ?? null,
    shippingAddress1: shipping?.address1 ?? null,
    shippingAddress2: shipping?.address2 ?? null,
    shippingNote: shipping?.note ?? null,
    shippingPrivacyAgreedAt: consents?.shippingPrivacy ? now : null,
    statusNotifications: consents?.statusNotifications ?? true,
  };
}

export function expectedDueDate(
  bizDate: string,
  days: number,
  holidays: string[],
): string {
  if (!Number.isInteger(days) || days < 0 || days > 36600)
    throw new Error('확정 납기 데이터가 올바르지 않습니다.');
  const d = new Date(`${bizDate}T00:00:00Z`);
  const excluded = new Set(holidays);
  for (let counted = 0; counted < days;) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (![0, 6].includes(d.getUTCDay()) && !excluded.has(dateOnly(d)))
      counted++;
  }
  return dateOnly(d);
}

/** 무통장 입금 기한(KST 날짜). 주문일(bizDate)은 세지 않는다 — 납기와 같은 규칙 */
export function paymentDueDate(bizDate: string, holidays: string[]): string {
  return expectedDueDate(bizDate, PAYMENT_DUE_BUSINESS_DAYS, holidays);
}

/** 상태·만료·리비전의 오류 우선순위. 만료 작업 실행 여부에 따라 응답이 달라지지 않는다. */
export function assertQuoteCanBePurchased(
  quote: Pick<
    typeof quotes.$inferSelect,
    'status' | 'expiresAt' | 'currentRevisionNo'
  >,
  revisionNo: number,
  now: Date,
): void {
  if (isQuoteExpired(quote, now)) fail(410, 'QUOTE_EXPIRED');
  if (quote.status !== 'QUOTED') fail(409, 'QUOTE_NOT_PURCHASABLE');
  if (quote.currentRevisionNo !== revisionNo)
    fail(409, 'QUOTE_REVISION_CHANGED');
}

@Injectable()
export class OrderCreationService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly authentication: OrderAuthentication,
    private readonly idempotency: IdempotencyService,
  ) {}

  async create(request: Request, body: unknown): Promise<IdempotentResponse> {
    const actor = await this.authentication.authenticate(request);
    const [account] = await this.db
      .select()
      .from(users)
      .where(eq(users.id, actor.userId));
    assertActiveActor(account, actor);
    if (actor.role !== 'CUSTOMER') fail(HttpStatus.FORBIDDEN, 'FORBIDDEN');
    const { quoteNo } = parseBody(orderQuoteTargetSchema, body);
    const [owned] = await this.db
      .select({ id: quotes.id })
      .from(quotes)
      .where(
        and(
          eq(quotes.quoteNo, quoteNo),
          eq(quotes.customerId, actor.userId),
          isNull(quotes.deletedAt),
        ),
      );
    if (!owned) fail(HttpStatus.NOT_FOUND, 'NOT_FOUND');
    return retryOnceOnDeadlock(() =>
      this.idempotency.execute(
        {
          scope: { type: 'USER', id: actor.userId },
          key: request.get('Idempotency-Key'),
          required: true,
          method: request.method,
          path: request.path,
          body,
        },
        async (tx) => {
          const command = parseBody(orderCreationSchema, body);
          return {
            status: 201,
            body: await this.createFromQuote(tx, actor, command),
          };
        },
      ),
    );
  }

  private async createFromQuote(
    tx: Tx,
    actor: OrderActor,
    command: CreateOrderCommand,
  ): Promise<OrderCreated> {
    const [account] = await tx
      .select()
      .from(users)
      .where(eq(users.id, actor.userId))
      .for('share');
    assertActiveActor(account, actor);

    const [initial] = await tx
      .select()
      .from(quotes)
      .where(
        and(
          eq(quotes.quoteNo, command.quoteNo),
          eq(quotes.customerId, account.id),
        ),
      );
    if (!initial || initial.deletedAt) fail(404, 'NOT_FOUND');

    // 공유 파일 잠금은 견적 배타 잠금보다 먼저 잡는다(ERD 전역 잠금 순서).
    const initialItems = await tx
      .select({ fileId: quoteRevisionItems.fileId })
      .from(quoteRevisions)
      .innerJoin(
        quoteRevisionItems,
        eq(quoteRevisionItems.quoteRevisionId, quoteRevisions.id),
      )
      .where(
        and(
          eq(quoteRevisions.quoteId, initial.id),
          eq(quoteRevisions.revisionNo, command.revisionNo),
        ),
      );
    const fileIds = [...new Set(initialItems.map((item) => item.fileId))].sort(
      compareText,
    );
    const files = fileIds.length
      ? await tx
          .select()
          .from(uploadedFiles)
          .where(inArray(uploadedFiles.id, fileIds))
          .orderBy(uploadedFiles.id)
          .for('share')
      : [];

    const [quote] = await tx
      .select()
      .from(quotes)
      .where(eq(quotes.id, initial.id))
      .for('update');
    if (!quote || quote.customerId !== account.id || quote.deletedAt)
      fail(404, 'NOT_FOUND');
    const [clock] = (
      await tx.execute(sql`SELECT t.now::text AS now,
      (t.now AT TIME ZONE 'Asia/Seoul')::date::text AS "bizDate"
      FROM (SELECT clock_timestamp() AS now) t`)
    ).rows as { now: string; bizDate: string }[];
    if (!clock) throw new Error('DB clock is unavailable');
    const { now: dbNow, bizDate } = clock;
    const now = new Date(dbNow);
    assertQuoteCanBePurchased(quote, command.revisionNo, now);
    const [revision] = await tx
      .select()
      .from(quoteRevisions)
      .where(
        and(
          eq(quoteRevisions.quoteId, quote.id),
          eq(quoteRevisions.revisionNo, command.revisionNo),
        ),
      );
    if (!revision) throw new Error('확정 견적 리비전이 없습니다.');
    const items = await tx
      .select()
      .from(quoteRevisionItems)
      .where(eq(quoteRevisionItems.quoteRevisionId, revision.id))
      .orderBy(quoteRevisionItems.itemNo);
    if (!items.length) throw new Error('확정 견적에 품목이 없습니다.');
    if (items.some((item) => item.quoteId !== quote.id))
      throw new Error('확정 리비전의 품목 관계가 견적과 일치하지 않습니다.');
    const fileMap = new Map(files.map((file) => [file.id, file]));
    await this.verifyFiles(tx, items, fileMap, account.id);

    const total = money(revision.totalKrw);
    // 견적 화면의 minimumOrderMet과 같은 값: 그 리비전을 계산한 정책 스냅샷, 부가세 포함 합계 기준 (quote-read.ts)
    const [policy] = await tx
      .select({ snapshot: pricingPolicies.snapshot })
      .from(pricingPolicies)
      .where(eq(pricingPolicies.id, revision.pricingPolicyId));
    const totalWithVat = total + money(revision.vatKrw);
    const minimum = minimumOrder(
      policySnapshotSchema.parse(policy?.snapshot).settings.PRICING
        .minimum_order_krw,
      totalWithVat,
    );
    if (!minimum.minimumOrderMet)
      fail(409, 'MINIMUM_ORDER_NOT_MET', {
        total,
        totalWithVat,
        shortfallKrw: minimum.shortfallKrw,
      });
    const warnings = await tx
      .select()
      .from(dfmResults)
      .where(
        and(
          inArray(
            dfmResults.quoteRevisionItemId,
            items.map((item) => item.id),
          ),
          eq(dfmResults.verdict, 'WARN'),
          eq(dfmResults.ackRequired, true), // 핀 없는 미세 피처 안내는 동의 제외 (DFM-11)
        ),
      );
    const warningItems = items
      .map((item) => ({
        itemNo: item.itemNo,
        ruleCodes: [
          ...new Set(
            warnings
              .filter((warning) => warning.quoteRevisionItemId === item.id)
              .map((warning) => warning.ruleCode),
          ),
        ].sort(compareText),
      }))
      .filter((item) => item.ruleCodes.length > 0);
    if (warningItems.length && command.acknowledgeDfmWarnings !== true)
      fail(422, 'DFM_WARN_NOT_ACKNOWLEDGED', { items: warningItems });

    const itemsTotal = money(revision.itemsTotalKrw);
    const vat = money(revision.vatKrw);
    const chargeAmount = money(total + vat);
    const { days, reviewFlags, requestedDueDate } = await this.reviewDeadline(
      tx,
      revision,
      bizDate,
    );
    // 입금 기한은 표시용이라 달력 설정이 없어도 주문을 막지 않고 주말만 뺀다 (조회 쪽 대체 계산과 같은 규칙)
    const paymentDue = paymentDueDate(
      bizDate,
      await calendarHolidays(tx, 'lenient'),
    );
    const [counter] = await tx
      .insert(dailySequences)
      .values({
        prefix: 'ORD',
        bizDate: new Date(`${bizDate}T00:00:00Z`),
        lastValue: 1,
      })
      .onConflictDoUpdate({
        target: [dailySequences.prefix, dailySequences.bizDate],
        set: { lastValue: sql`${dailySequences.lastValue} + 1` },
      })
      .returning();
    if (!counter) throw new Error('Order sequence allocation failed');
    const orderNo = `ORD-${bizDate.replaceAll('-', '').slice(2)}-${String(counter.lastValue).padStart(4, '0')}`;
    const orderId = uuidV7();
    await tx.insert(orders).values({
      id: orderId,
      orderNo,
      customerId: account.id,
      quoteId: quote.id,
      quoteRevisionId: revision.id,
      status: 'RECEIVED',
      statusOccurredAt: now,
      paymentStatus: 'UNPAID',
      itemsTotalKrw: itemsTotal,
      totalKrw: total,
      vatKrw: vat,
      vatRate: revision.vatRate,
      currency: revision.currency,
      reviewFlags,
      leadTimeBusinessDays: days,
      paymentDueDate: new Date(`${paymentDue}T00:00:00Z`),
      dfmWarnAcknowledgedAt: warningItems.length ? now : null,
      ...shippingColumns(command, now),
    });
    const storedItems = items.map((item) => ({
      id: uuidV7(),
      itemNo: `${orderNo}-${String(item.itemNo).padStart(2, '0')}`,
      orderId,
      quoteRevisionItemId: item.id,
      fileId: item.fileId,
      outputMeshAnalysisId: item.outputMeshAnalysisId,
      materialCode: present(item.materialCode),
      quantity: present(item.quantity),
      layerHeightMm: present(item.layerHeightMm),
      finishCodes: item.finishCodes,
      orientation: present(item.orientation),
      requestedDueDate,
      unitPriceKrw: money(item.unitPriceKrw),
      quantityDiscountRate: present(item.quantityDiscountRate),
      pricingSource: present(item.pricingSource),
      lineFixedCostKrw: money(item.lineFixedCostKrw),
      lineTotalKrw: money(item.lineTotalKrw),
      currency: revision.currency,
      acknowledgedWarnRules:
        warningItems.find((warning) => warning.itemNo === item.itemNo)
          ?.ruleCodes ?? [],
    }));
    if (
      storedItems.reduce((sum, item) => sum + item.lineTotalKrw, 0) !==
      itemsTotal
    )
      throw new Error('확정 견적의 품목 합계가 일치하지 않습니다.');
    await tx.insert(orderItems).values(storedItems);
    await tx.insert(orderStatusEvents).values({
      id: uuidV7(),
      orderId,
      seq: 1,
      fromStatus: null,
      toStatus: 'RECEIVED',
      applied: true,
      actorType: 'CUSTOMER',
      actorUserId: account.id,
      source: 'WEB',
      occurredAt: now,
    });
    await tx.insert(notifications).values({
      id: uuidV7(),
      userId: account.id,
      orderId,
      channel: 'EMAIL',
      template: 'ORDER_RECEIVED',
      recipientEmail: account.email,
      dedupeKey: `ORDER:${orderId}:1`,
      status: 'PENDING',
    });
    if (!revision.requestedDueDate) {
      // 희망 납기를 비우고 주문하면 그날 기준 제작 기간 뒤 날짜를 희망 납기로 남긴다 (5차 QA).
      // 주문 목록 · 상세 · 주문서 PDF는 확정 리비전의 희망 납기를 읽는다
      await tx
        .update(quoteRevisions)
        .set({ requestedDueDate })
        .where(eq(quoteRevisions.id, revision.id));
    }
    await tx
      .update(quotes)
      .set({
        status: 'ACCEPTED',
        requestedDueDate,
        updatedAt: now,
      })
      .where(eq(quotes.id, quote.id));
    const response: OrderCreated = {
      orderNo,
      status: 'RECEIVED',
      paymentStatus: 'UNPAID',
      currency: revision.currency,
      quote: { quoteNo: quote.quoteNo, revisionNo: revision.revisionNo },
      items: storedItems.map((item) => ({
        itemNo: item.itemNo,
        fileName: fileMap.get(item.fileId)?.originalName ?? null,
        materialCode: item.materialCode,
        quantity: item.quantity,
        lineTotal: item.lineTotalKrw,
      })),
      itemsTotal,
      total,
      vat,
      chargeAmount,
      reviewFlags,
      leadTimeBusinessDays: days,
      paymentDueDate: paymentDue,
    };
    return response;
  }

  private async verifyFiles(
    tx: Tx,
    items: RevisionItem[],
    files: Map<string, UploadedFile>,
    customerId: string,
  ): Promise<void> {
    const outputIds = [
      ...new Set(
        items.flatMap((item) =>
          item.outputMeshAnalysisId ? [item.outputMeshAnalysisId] : [],
        ),
      ),
    ];
    const outputs = outputIds.length
      ? await tx
          .select()
          .from(meshAnalyses)
          .where(inArray(meshAnalyses.id, outputIds))
      : [];
    const outputMap = new Map(outputs.map((output) => [output.id, output]));
    assertFilesCanBeOrdered(items, files, outputMap, customerId);
  }

  private async reviewDeadline(tx: Tx, revision: Revision, bizDate: string) {
    const days = present(revision.leadTimeBusinessDays);
    if (!Number.isInteger(days) || days < 0 || days > 36600)
      throw new Error('확정 납기 데이터가 올바르지 않습니다.');
    const reviewFlags: string[] = [];
    if (revision.requestedDueDate) {
      const holidays = await calendarHolidays(tx);
      if (
        expectedDueDate(bizDate, days, holidays) >
        dateOnly(revision.requestedDueDate)
      )
        reviewFlags.push('DUE_DATE_AT_RISK');
      return { days, reviewFlags, requestedDueDate: revision.requestedDueDate };
    }
    // 비워 두면 가장 빠르게 만든다(02 안내): 주문일 기준 제작 기간(기본 5영업일) 뒤 날짜. 늦어질 일이 없어 검토 표시도 없다.
    // 입금 기한처럼 달력 설정이 없어도 주문을 막지 않고 주말만 뺀다
    const due = expectedDueDate(
      bizDate,
      days,
      await calendarHolidays(tx, 'lenient'),
    );
    return {
      days,
      reviewFlags,
      requestedDueDate: new Date(`${due}T00:00:00Z`),
    };
  }
}
