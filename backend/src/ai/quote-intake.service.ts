import { shouldReviewIntake } from './intake-review';
import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, asc, desc, eq, isNull, max, sql } from 'drizzle-orm';
import type { Request } from 'express';
import { z } from 'zod';
import { guestSessionRequired, lockGuestSession } from '../auth/guest-session';
import { AuthKeys } from '../auth/auth-crypto';
import { RateLimitService } from '../auth/rate-limit.service';
import { ApiError } from '../common/api-error';
import { uuidv7 } from '../common/uuid';
import { parseBody } from '../common/validation';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import * as s from '../db/schema';
import {
  fileProblem,
  firstFileProblem,
  type FileProblem,
} from '../files/file-errors';
import { clarificationMaxRounds } from '../policy/policy.schema';
import {
  IntakeAuthentication,
  type IntakeActor,
} from './intake-authentication';
import { abandonPendingInterprets, maskIntakeLog } from './intake-log';
import { AiIntakeService } from './intake.service';
import { intakeTexts, keywordHits, remainingKeywords } from './intake-keywords';
import {
  clearedKeys,
  judgedKeys,
  KeywordJudge,
  reviewKeywords,
} from './keyword-context';
import {
  emptyProposal,
  validOptions,
  PROMPT_VERSION,
  type IntakeInput,
  type Options,
} from './intake.types';
import {
  commonPatchSchema,
  interpretSchema,
  itemCreateSchema,
  itemFileSchema,
  optionPatchSchema,
  quoteCreateSchema,
  reorderSchema,
} from './quote-intake.schema';
import { reorderOptions, type OrderedOptions } from './reorder-options';
import {
  matchSpecRows,
  SPEC_PARSE_VERSION,
  specOptions,
  specParseSummary,
  type SpecParseResult,
} from './spec-parse';
import { SpecParserService } from './spec-parser.service';
import { SpecReaderService, type SpecReading } from './spec-reader.service';
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Quote = typeof s.quotes.$inferSelect;
// 고객이 버릴 수 있는 상태 (S15P31D110-380). 검토 중·주문한 견적은 운영·주문이 물려 있어 뺀다
const DISCARDABLE = new Set<Quote['status']>([
  'DRAFT',
  'QUOTED',
  'EXPIRED',
  'REJECTED',
]);
type File = typeof s.uploadedFiles.$inferSelect;
const FILE_PROBLEM_MESSAGES: Record<FileProblem, string> = {
  FILE_DELETED: '삭제된 파일입니다',
  FILE_NOT_READY: '파일 업로드를 완료해 주세요',
  FILE_INVALID: '사용할 수 없는 파일입니다',
};
const reviewSchema = z.object({
  keywords: z.array(z.string()),
  prohibited_keywords: z.array(z.string()),
  ai_clarification_max_rounds: clarificationMaxRounds.default(2),
});
const logStateSchema = z.object({ questions: z.array(z.string()).default([]) });
// 회차 기록의 result (질문은 가려서 저장됨). 실패·포기 회차는 result가 없을 수 있다
const roundStateSchema = logStateSchema.extend({
  manualInputRequired: z.boolean().optional(),
  stale: z.boolean().optional(),
  baseVersion: z.string().optional(),
});
// 이 시간 안에 시작한 미완료 회차는 진행 중으로 본다 (그보다 오래되면 다음 해석이 포기로 닫는다).
// 해석 경로의 nginx 대기(1200초)와 같다. 설정상 최대 예산 1025초·기본 설정 595초보다 길어야
// 아직 도는 요청을 포기로 닫고 전사·해석을 두 번 돌리지 않는다. 대신 서버가 해석 중 죽으면
// 그 견적은 최대 20분 동안 다시 해석할 수 없다 (MR !148 리뷰 P3)
export const INTERPRET_PENDING_MS = 1_200_000;
const kstDate = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(
    new Date(),
  );
const notFound = () =>
  new ApiError(404, 'NOT_FOUND', '견적 또는 파일을 찾을 수 없습니다');
/** 품목에 지금 저장된 조건(사양서 값을 덮기 전) */
const currentOptions = (item: typeof s.quoteItems.$inferSelect) => ({
  materialCode: item.materialCode,
  quantity: item.quantity,
  finishCodes: item.finishCodes,
  layerHeightMm:
    item.layerHeightMm === null ? null : Number(item.layerHeightMm),
});
/** 사양서의 희망 수령일. 사양서를 붙일 때(onlyItemNo 없음)만, 내일 이후 날짜만 넣는다 */
function specDueDate(
  result: SpecParseResult,
  onlyItemNo: number | undefined,
): string | null {
  return onlyItemNo === undefined &&
    result.requestedDueDate &&
    result.requestedDueDate.value > kstDate()
    ? result.requestedDueDate.value
    : null;
}
@Injectable()
export class QuoteIntakeService {
  private readonly logger = new Logger(QuoteIntakeService.name);
  constructor(
    @Inject(DRIZZLE)
    private readonly db: Db,
    private readonly auth: IntakeAuthentication,
    private readonly ai: AiIntakeService,
    private readonly rate: RateLimitService,
    private readonly specs: SpecReaderService,
    private readonly keys: AuthKeys,
    private readonly keywordJudge: KeywordJudge,
    private readonly specParser: SpecParserService,
  ) {}
  private owner(actor: IntakeActor) {
    return actor.kind === 'USER'
      ? eq(s.quotes.customerId, actor.id)
      : eq(s.quotes.guestSessionId, actor.id);
  }
  /** 공통 잠금 순서: 주체 → 파일 → 견적 → 품목. AI 네트워크 호출 때는 잠금이 없다. */
  private async lockActor(tx: Tx, actor: IntakeActor, exclusive = false) {
    if (actor.kind === 'USER') {
      const [user] = await tx
        .select()
        .from(s.users)
        .where(eq(s.users.id, actor.id))
        .for(exclusive ? 'update' : 'share');
      if (
        user?.status !== 'ACTIVE' ||
        user.deletedAt ||
        user.role !== 'CUSTOMER' ||
        user.tokenVersion !== actor.tokenVersion
      )
        throw new ApiError(401, 'UNAUTHORIZED', '다시 로그인하세요');
    } else if (!(await lockGuestSession(tx, actor.id, exclusive))) {
      throw guestSessionRequired();
    }
  }
  private async ownedQuote(
    tx: Tx,
    actor: IntakeActor,
    quoteNo: string,
    lock = false,
  ) {
    const query = tx
      .select()
      .from(s.quotes)
      .where(
        and(
          eq(s.quotes.quoteNo, quoteNo),
          this.owner(actor),
          isNull(s.quotes.deletedAt),
        ),
      );
    const [quote] = lock ? await query.for('update') : await query;
    if (!quote) throw notFound();
    return quote;
  }
  private editable(quote: Quote) {
    if (quote.status !== 'DRAFT')
      throw new ApiError(
        409,
        'QUOTE_NOT_EDITABLE',
        '작성 중인 견적만 수정할 수 있습니다',
      );
  }
  /** 버리기는 고치기(editable, DRAFT만)와 따로 본다 */
  private discardable(quote: Quote) {
    if (!DISCARDABLE.has(quote.status))
      throw new ApiError(
        409,
        'QUOTE_NOT_EDITABLE',
        '검토 중이거나 주문한 견적은 버릴 수 없습니다',
      );
  }
  private async mutateDraft<T>(
    request: Request,
    quoteNo: string,
    work: (tx: Tx, quote: Quote) => Promise<T>,
    check = (quote: Quote) => this.editable(quote),
  ): Promise<T> {
    const actor = await this.auth.authenticate(request);
    return this.db.transaction(async (tx) => {
      await this.lockActor(tx, actor);
      const quote = await this.ownedQuote(tx, actor, quoteNo, true);
      check(quote);
      return work(tx, quote);
    });
  }
  /**
   * 요청 파일(공개 id)을 UUID 순으로 잠그고 확인한다. 판정 순서: 없거나 남의 파일 404 → 종류 400
   * → 파일 상태(ERD 1.9: 삭제 410 → 업로드 중 409 → 해석 불가 422, 같은 종류면 앞 항목).
   * details: 어느 품목인지 (견적 생성 { itemIndex }, 다시 견적 { itemNo }). 404에는 붙이지 않는다
   */
  private async files(
    tx: Tx,
    actor: IntakeActor,
    entries: {
      id: string;
      kind: 'MODEL' | 'SPEC_DOC';
      details?: Record<string, unknown>;
    }[],
  ) {
    const ids = entries.map((entry) => entry.id);
    // 외부 ID를 SQL 값으로만 사용한다.
    const rows = await tx
      .select()
      .from(s.uploadedFiles)
      .where(
        sql`${s.uploadedFiles.publicId} IN (${
          ids.length
            ? sql.join(
                ids.map((id) => sql`${id}`),
                sql`, `,
              )
            : sql`NULL`
        })`,
      )
      .orderBy(asc(s.uploadedFiles.id))
      .for('share');
    const found = entries.map((entry) => {
      const row = rows.find((file) => file.publicId === entry.id);
      if (
        !row ||
        (actor.kind === 'USER'
          ? row.ownerId !== actor.id
          : row.guestSessionId !== actor.id)
      )
        throw notFound();
      return { ...entry, row };
    });
    const wrongKind = found.find((entry) => entry.row.kind !== entry.kind);
    if (wrongKind)
      throw new ApiError(
        400,
        'VALIDATION_FAILED',
        '파일 종류가 맞지 않습니다',
        wrongKind.details,
      );
    const problem = firstFileProblem(found, (entry) => entry.row);
    if (problem)
      throw new ApiError(
        problem.status,
        problem.code,
        FILE_PROBLEM_MESSAGES[problem.code],
        problem.entry.details,
      );
    return new Map<string, File>(found.map((entry) => [entry.id, entry.row]));
  }
  private async policy(tx: Tx) {
    // 하나의 트랜잭션 연결에서 쿼리를 동시에 실행하지 않는다 (pg 9 호환).
    const materials = await tx
      .select()
      .from(s.materials)
      .where(eq(s.materials.active, true));
    const finishes = await tx
      .select()
      .from(s.finishes)
      .where(and(eq(s.finishes.active, true), eq(s.finishes.required, false)));
    const required = await tx
      .select({ code: s.finishes.code })
      .from(s.finishes)
      .where(and(eq(s.finishes.active, true), eq(s.finishes.required, true)));
    const relations = await tx.select().from(s.materialFinishes);
    const settings = await tx
      .select()
      .from(s.policySettings)
      .where(eq(s.policySettings.key, 'REVIEW'));
    const machines = await tx
      .select()
      .from(s.machineProfiles)
      .where(eq(s.machineProfiles.active, true));
    const pricing = await tx
      .select()
      .from(s.policySettings)
      .where(eq(s.policySettings.key, 'PRICING'));
    const review = reviewSchema.safeParse(settings[0]?.value);
    const machine = machines.find(
      (row) => row.code === pricing[0]?.value.default_machine_code,
    );
    if (!review.success || !machine || !materials.length)
      throw new ApiError(
        503,
        'AI_POLICY_NOT_CONFIGURED',
        'AI 해석 정책을 먼저 설정해 주세요',
      );
    return {
      materials: materials.map((material) => ({
        code: material.code,
        name: material.name,
        layerHeightsMm: Object.keys(material.secPerLayer)
          .map(Number)
          .filter((height) =>
            machine.layerHeightsMm.map(Number).includes(height),
          ),
        allowedFinishCodes: relations
          .filter((relation) => relation.materialId === material.id)
          .flatMap((relation) =>
            finishes
              .filter((finish) => finish.id === relation.finishId)
              .map((finish) => finish.code),
          ),
      })),
      finishes: finishes.map(({ code, name }) => ({ code, name })),
      keywords: {
        caution: review.data.keywords,
        prohibited: review.data.prohibited_keywords,
      },
      maxRounds: review.data.ai_clarification_max_rounds,
      requiredFinishCodes: required.map((row) => row.code),
    };
  }
  private async snapshot(tx: Tx, quote: Quote) {
    const rows = await tx
      .select({
        item: s.quoteItems,
        file: s.uploadedFiles,
        job: s.analysisJobs,
        mesh: s.meshAnalyses,
      })
      .from(s.quoteItems)
      .innerJoin(s.uploadedFiles, eq(s.uploadedFiles.id, s.quoteItems.fileId))
      .leftJoin(
        s.analysisJobs,
        eq(s.analysisJobs.id, s.uploadedFiles.currentAnalysisJobId),
      )
      .leftJoin(
        s.meshAnalyses,
        eq(s.meshAnalyses.id, s.analysisJobs.meshAnalysisId),
      )
      .where(
        and(eq(s.quoteItems.quoteId, quote.id), isNull(s.quoteItems.removedAt)),
      )
      .orderBy(asc(s.quoteItems.itemNo));
    const items = rows.map(({ item, file, job, mesh }) => ({
      itemNo: item.itemNo,
      fileName: file.originalName ?? file.publicId,
      fileRef: file.publicId,
      ...(job?.status === 'SUCCEEDED' &&
      mesh?.bboxXMm &&
      mesh.bboxYMm &&
      mesh.bboxZMm
        ? {
            bboxMm: {
              x: Number(mesh.bboxXMm),
              y: Number(mesh.bboxYMm),
              z: Number(mesh.bboxZMm),
            },
          }
        : {}),
      current: {
        materialCode: item.materialCode,
        quantity: item.quantity,
        finishCodes: item.finishCodes,
        layerHeightMm:
          item.layerHeightMm === null ? null : Number(item.layerHeightMm),
      },
    }));
    const baseVersion = createHash('sha256')
      .update(JSON.stringify({ updatedAt: quote.updatedAt, items }))
      .digest('hex');
    const keywordTexts = rows
      .flatMap(({ item }) => [
        item.requestedMaterialText,
        item.requestedFinishText,
      ])
      .filter((text): text is string => text !== null);
    // 원래 주문 옵션은 AI 입력·baseVersion에 넣지 않고 응답에만 쓴다 (items와 같은 순서)
    const draftOptions = rows.map(
      ({ item }) => (item.draftOptions as OrderedOptions | null) ?? null,
    );
    return { items, baseVersion, keywordTexts, draftOptions };
  }
  /** 접수용 형식 (api.md 5장). 고객 응답 전부와 운영자·관리자의 확정 전 조회가 같이 쓴다 */
  async response(tx: Tx, quote: Quote) {
    const snapshot = await this.snapshot(tx, quote);
    return {
      quoteNo: quote.quoteNo,
      status: quote.status,
      requestText: quote.requestText,
      customerNote: quote.customerNote,
      requestedDueDate:
        quote.requestedDueDate?.toISOString().slice(0, 10) ?? null,
      needsReview: quote.needsReview,
      baseVersion: snapshot.baseVersion,
      items: snapshot.items.map((item, index) => ({
        itemNo: item.itemNo,
        file: { fileId: item.fileRef, name: item.fileName },
        options: item.current,
        draftOptions: snapshot.draftOptions[index] ?? null,
      })),
      specFile: await this.specFile(tx, quote, snapshot.items),
      interpretation: await this.interpretation(tx, quote),
    };
  }
  /**
   * 붙은 사양서 (S15P31D110-276). 없거나 삭제됐으면 null.
   * 2차 QA 39(11/14 결정)부터 사양서는 읽었든 못 읽었든 운영자 확인 사유가 아니라 interpreted는 늘 true다
   * (FE 아래 바의 '사양서 확인' 사유가 이 값으로 꺼진다). parsed는 마지막 전용 파싱의 요약이다
   */
  private async specFile(
    tx: Tx,
    quote: Quote,
    items: readonly { fileName: string }[],
  ) {
    if (!quote.specFileId) return null;
    const [file] = await tx
      .select()
      .from(s.uploadedFiles)
      .where(eq(s.uploadedFiles.id, quote.specFileId));
    if (!file || fileProblem(file) === 'FILE_DELETED') return null;
    const [log] = await tx
      .select({ result: s.aiCallLogs.result })
      .from(s.aiCallLogs)
      .where(
        and(
          eq(s.aiCallLogs.quoteId, quote.id),
          eq(s.aiCallLogs.kind, 'SPEC_READ'),
          eq(s.aiCallLogs.inputFileId, file.id),
          eq(s.aiCallLogs.promptVersion, SPEC_PARSE_VERSION),
        ),
      )
      .orderBy(desc(s.aiCallLogs.createdAt), desc(s.aiCallLogs.id))
      .limit(1);
    return {
      fileId: file.publicId,
      name: file.originalName ?? file.publicId,
      interpreted: true,
      parsed: specParseSummary(log?.result, items),
    };
  }
  /**
   * 02 새로고침 때 되물음을 되살리도록 마지막 해석 회차의 상태를 기존 ai_call_logs에서 읽는다 (S15P31D110-161).
   * 조회는 회차를 올리지 않는다. 품목별 제안은 저장하지 않는 정책(API 5.2)이라 돌려주지 않는다.
   */
  private async interpretation(tx: Tx, quote: Quote) {
    const interpretLogs = and(
      eq(s.aiCallLogs.quoteId, quote.id),
      eq(s.aiCallLogs.kind, 'INTERPRET'),
    );
    // 마지막 회차의 시도만 읽는다. 기록이 쌓여도 조회 비용이 회차 수에 따라 늘지 않게 한다
    const [{ lastRound } = { lastRound: null }] = await tx
      .select({ lastRound: max(s.aiCallLogs.round) })
      .from(s.aiCallLogs)
      .where(interpretLogs);
    if (lastRound === null) return null;
    const logs = await tx
      .select({
        error: s.aiCallLogs.error,
        result: s.aiCallLogs.result,
        createdAt: s.aiCallLogs.createdAt,
      })
      .from(s.aiCallLogs)
      .where(and(interpretLogs, eq(s.aiCallLogs.round, lastRound)))
      .orderBy(desc(s.aiCallLogs.attemptNo));
    const last = logs[0];
    if (!last) return null;
    const inProgress = logs.some(
      (log) =>
        log.error === 'IN_PROGRESS' &&
        log.createdAt.getTime() > Date.now() - INTERPRET_PENDING_MS,
    );
    const state = roundStateSchema.safeParse(last.result).data;
    const settings = await tx
      .select({ value: s.policySettings.value })
      .from(s.policySettings)
      .where(eq(s.policySettings.key, 'REVIEW'));
    const maxRounds =
      reviewSchema.safeParse(settings[0]?.value).data
        ?.ai_clarification_max_rounds ?? null;
    const round = lastRound;
    return {
      round,
      maxRounds,
      questions: inProgress ? [] : (state?.questions ?? []),
      // 결과가 없는 회차(실패·포기)는 고객이 직접 입력한다
      manualInputRequired: inProgress
        ? false
        : (state?.manualInputRequired ?? true),
      stale: state?.stale ?? false,
      // 이 회차가 기준으로 한 견적 판. 옵션·품목 수정뿐 아니라 형상 분석 결과 반영으로도 달라진다
      // 버전 차이만으로 고객 수정이나 질문 해결을 단정하지 않는다
      baseVersion: inProgress ? null : (state?.baseVersion ?? null),
      inProgress,
      roundLimitReached: maxRounds !== null && round >= maxRounds,
    };
  }
  private options(
    patch: z.infer<typeof optionPatchSchema>,
    current: Options = newOptions(),
  ): Options {
    return {
      materialCode:
        patch.materialCode === undefined
          ? current.materialCode
          : patch.materialCode,
      quantity:
        patch.quantity === undefined ? current.quantity : patch.quantity,
      finishCodes: patch.finishCodes ?? current.finishCodes,
      layerHeightMm:
        patch.layerHeightMm === undefined
          ? current.layerHeightMm
          : patch.layerHeightMm,
    };
  }
  /**
   * 옵션을 검사하고 저장할 값을 돌려준다. 필수 후공정은 늘 가격에 들어가므로(pricing-engine)
   * `GET /materials` 목록 그대로 보내도 받아 주되 저장하지 않는다 (S15P31D110-282)
   */
  private validateOptions(
    raw: Options,
    policy: Awaited<ReturnType<QuoteIntakeService['policy']>>,
    itemNo: number,
  ): Options {
    const options = {
      ...raw,
      finishCodes: raw.finishCodes.filter(
        (code) => !policy.requiredFinishCodes.includes(code),
      ),
    };
    const input: IntakeInput = {
      text: '',
      today: kstDate(),
      items: [],
      history: [],
      ...policy,
    };
    if (
      !validOptions(options, input) ||
      new Set(options.finishCodes).size !== options.finishCodes.length
    )
      throw new ApiError(
        400,
        input.materials.some(
          (material) =>
            material.code === options.materialCode &&
            options.finishCodes.some(
              (code) => !material.allowedFinishCodes.includes(code),
            ),
        )
          ? 'MATERIAL_FINISH_INCOMPATIBLE'
          : 'VALIDATION_FAILED',
        '현재 정책에서 가능한 재질·수량·후공정·적층 높이 조합을 선택해 주세요',
        { itemNo },
      );
    return options;
  }
  /**
   * 작품 기본 견적 조건(S15P31D110-359)을 지금 정책으로 검사해 저장할 값을 돌려준다.
   * 정책은 나중에 바뀔 수 있으므로 주문하기의 견적 생성이 다시 검사한다
   */
  async checkOptions(patch: z.infer<typeof optionPatchSchema>) {
    return this.db.transaction(async (tx) =>
      this.validateOptions(this.options(patch), await this.policy(tx), 1),
    );
  }
  async get(request: Request, quoteNo: string) {
    const actor = await this.auth.authenticate(request);
    return this.db.transaction(async (tx) => {
      await this.lockActor(tx, actor);
      return this.response(tx, await this.ownedQuote(tx, actor, quoteNo));
    });
  }
  async create(request: Request, body: unknown) {
    const actor = await this.auth.authenticate(request);
    const input = parseBody(quoteCreateSchema, body);
    const created = await this.db.transaction(async (tx) => {
      await this.lockActor(tx, actor, true);
      const [drafts] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(s.quotes)
        .where(
          and(
            this.owner(actor),
            eq(s.quotes.status, 'DRAFT'),
            isNull(s.quotes.deletedAt),
          ),
        );
      if ((drafts?.count ?? 0) >= (actor.kind === 'USER' ? 50 : 20))
        throw new ApiError(
          429,
          'RATE_LIMITED',
          '작성 중인 견적 수를 초과했습니다',
          {
            reason: actor.kind === 'USER' ? 'DRAFT_LIMIT' : 'GUEST_DRAFT_LIMIT',
          },
        );
      // 사양서의 독점 연결은 배타 잠금으로 직렬화한다.
      let spec: File | undefined;
      const fileIds = [
        ...input.items.map((item) => item.fileId),
        ...(input.specFileId ? [input.specFileId] : []),
      ];
      await tx
        .select()
        .from(s.uploadedFiles)
        .where(
          sql`${s.uploadedFiles.publicId} IN (${
            fileIds.length
              ? sql.join(
                  fileIds.map((id) => sql`${id}`),
                  sql`, `,
                )
              : sql`NULL`
          })`,
        )
        .orderBy(asc(s.uploadedFiles.id))
        .for('update');
      // 품목·사양서를 함께 판정한다 (ERD 1.9). 품목 오류는 요청 배열 위치(itemIndex, 0부터)
      const files = await this.files(tx, actor, [
        ...input.items.map((item, itemIndex) => ({
          id: item.fileId,
          kind: 'MODEL' as const,
          details: { itemIndex },
        })),
        ...(input.specFileId
          ? [{ id: input.specFileId, kind: 'SPEC_DOC' as const }]
          : []),
      ]);
      if (input.specFileId) {
        spec = files.get(input.specFileId);
        const used = await tx
          .select({ id: s.quotes.id })
          .from(s.quotes)
          .where(eq(s.quotes.specFileId, spec!.id));
        if (used.length)
          throw new ApiError(
            400,
            'VALIDATION_FAILED',
            '다른 견적에 연결된 사양서입니다',
          );
      }
      const policy = await this.policy(tx);
      const options = input.items.map((item, index) =>
        this.validateOptions(this.options(item), policy, index + 1),
      );
      // 만들어진 견적만 센다: 앞의 거절은 세지 않고, 이 트랜잭션이 롤백되면 센 것도 되돌아감
      await this.consumeDailyQuote(actor, request, tx);
      const quote = await this.insertQuote(tx, actor, {
        requestText: input.requestText ?? null,
        customerNote: input.customerNote ?? null,
        requestedDueDate: input.requestedDueDate
          ? new Date(input.requestedDueDate)
          : null,
        specFileId: spec?.id ?? null,
      });
      if (input.items.length)
        await tx.insert(s.quoteItems).values(
          input.items.map((item, index) => ({
            id: uuidv7(),
            quoteId: quote.id,
            itemNo: index + 1,
            fileId: files.get(item.fileId)!.id,
            ...options[index]!,
            layerHeightMm: item.layerHeightMm?.toFixed(2) ?? null,
            requestedMaterialText: item.requestedMaterialText ?? null,
            requestedFinishText: item.requestedFinishText ?? null,
          })),
        );
      return { response: await this.response(tx, quote), spec };
    });
    // 처음부터 붙어 온 사양서도 읽어 품목에 넣는다 (2차 QA 39)
    return created.spec
      ? this.attachSpec(actor, created.response, created.spec)
      : created.response;
  }
  /**
   * 다시 견적 (api.md 7장, ERD 6.10): 주문 품목을 같은 파일로 새 DRAFT 견적 1장에 담는다.
   * 원래 옵션은 draft_options에 두고, 작업 옵션은 지금 정책에서 고를 수 있는 값만 넣는다.
   * 가격은 견적 받기 때 현재 정책으로 계산한다. DRAFT 상한은 보지 않고 하루 생성 한도만 센다
   */
  async reorder(request: Request, orderNo: string, body: unknown) {
    const actor = await this.auth.customer(request);
    const ordered = await this.db
      .select({
        orderId: s.orders.id,
        itemNo: s.orderItems.itemNo,
        fileRef: s.uploadedFiles.publicId,
        materialCode: s.orderItems.materialCode,
        quantity: s.orderItems.quantity,
        finishCodes: s.orderItems.finishCodes,
        layerHeightMm: s.orderItems.layerHeightMm,
      })
      .from(s.orders)
      .innerJoin(s.orderItems, eq(s.orderItems.orderId, s.orders.id))
      .innerJoin(s.uploadedFiles, eq(s.uploadedFiles.id, s.orderItems.fileId))
      .where(
        and(eq(s.orders.orderNo, orderNo), eq(s.orders.customerId, actor.id)),
      )
      .orderBy(asc(s.orderItems.itemNo));
    // 남의 주문에는 본문 검증 결과를 보여 주지 않는다 (주문에는 품목이 항상 있다)
    if (!ordered.length)
      throw new ApiError(404, 'NOT_FOUND', '주문을 찾을 수 없습니다');
    const { itemNos } = parseBody(reorderSchema, body ?? {});
    if (itemNos?.some((no) => !ordered.some((item) => item.itemNo === no)))
      throw new ApiError(
        400,
        'VALIDATION_FAILED',
        '요청 형식이 올바르지 않습니다',
        {
          fields: [
            { path: 'itemNos', reason: '이 주문의 품목 번호가 아닙니다' },
          ],
        },
      );
    const chosen = itemNos
      ? ordered.filter((item) => itemNos.includes(item.itemNo))
      : ordered;
    return this.db.transaction(async (tx) => {
      await this.lockActor(tx, actor, true);
      const files = await this.files(
        tx,
        actor,
        chosen.map((item) => ({
          id: item.fileRef,
          kind: 'MODEL' as const,
          details: { itemNo: item.itemNo },
        })),
      );
      const { materials } = await this.policy(tx);
      // 만들어진 견적만 센다 (이 트랜잭션이 롤백되면 센 것도 되돌아감)
      await this.consumeDailyQuote(actor, request, tx);
      const quote = await this.insertQuote(tx, actor, {
        sourceOrderId: chosen[0]!.orderId,
      });
      await tx.insert(s.quoteItems).values(
        chosen.map((item, index) => {
          const original: OrderedOptions = {
            materialCode: item.materialCode,
            quantity: item.quantity,
            finishCodes: item.finishCodes,
            layerHeightMm: Number(item.layerHeightMm),
          };
          const options = reorderOptions(original, materials);
          return {
            id: uuidv7(),
            quoteId: quote.id,
            itemNo: index + 1,
            fileId: files.get(item.fileRef)!.id,
            ...options,
            layerHeightMm: options.layerHeightMm?.toFixed(2) ?? null,
            draftOptions: original,
          };
        }),
      );
      return this.response(tx, quote);
    });
  }
  /**
   * 견적 생성 하루 한도 (api.md 호출 제한, 넘으면 429 reason DAILY_QUOTE_LIMIT).
   * 새 견적·다시 견적이 같은 카운터를 쓴다. 견적을 만드는 트랜잭션 안에서 세므로 롤백되면 센 것도 되돌린다
   */
  private async consumeDailyQuote(
    actor: IntakeActor,
    request: Request,
    tx: Tx,
  ) {
    await this.rate.consume(
      `quote-create:${actor.kind}:${actor.id}`,
      actor.kind === 'USER' ? 100 : 50,
      86400,
      tx,
      'DAILY_QUOTE_LIMIT',
    );
    // 비회원은 세션을 새로 만들면 세션 한도가 풀리므로 IP로도 센다 (ERD 4.6)
    if (actor.kind !== 'USER')
      await this.rate.consume(
        `quote-create:IP:${this.keys.subjectHash(request.ip ?? 'unknown')}`,
        50,
        86400,
        tx,
        'DAILY_QUOTE_LIMIT',
      );
  }
  /** 견적 번호(Q-YYMMDD-NNNN)를 발급하고 DRAFT 견적 행을 만든다 */
  private async insertQuote(
    tx: Tx,
    actor: IntakeActor,
    values: Partial<typeof s.quotes.$inferInsert>,
  ) {
    const today = kstDate();
    const [sequence] = await tx
      .insert(s.dailySequences)
      .values({ prefix: 'Q', bizDate: new Date(today), lastValue: 1 })
      .onConflictDoUpdate({
        target: [s.dailySequences.prefix, s.dailySequences.bizDate],
        set: { lastValue: sql`${s.dailySequences.lastValue} + 1` },
      })
      .returning();
    const quoteNo = `Q-${today.slice(2).replaceAll('-', '')}-${String(sequence!.lastValue).padStart(4, '0')}`;
    const [quote] = await tx
      .insert(s.quotes)
      .values({
        ...values,
        id: uuidv7(),
        quoteNo,
        ...(actor.kind === 'USER'
          ? { customerId: actor.id }
          : { guestSessionId: actor.id }),
      })
      .returning();
    if (!quote) throw new Error('QUOTE_CREATE_FAILED');
    return quote;
  }
  async addItem(request: Request, quoteNo: string, body: unknown) {
    const actor = await this.auth.authenticate(request);
    // 다른 소유자의 요청에는 본문 검증 결과를 노출하지 않는다.
    await this.db.transaction((tx) => this.ownedQuote(tx, actor, quoteNo));
    const patch = parseBody(itemCreateSchema, body);
    return this.db.transaction(async (tx) => {
      await this.lockActor(tx, actor);
      const files = await this.files(tx, actor, [
        { id: patch.fileId, kind: 'MODEL' },
      ]);
      const quote = await this.ownedQuote(tx, actor, quoteNo, true);
      this.editable(quote);
      const policy = await this.policy(tx);
      const [last] = await tx
        .select({
          max: sql<number>`coalesce(max(${s.quoteItems.itemNo}), 0)::int`,
        })
        .from(s.quoteItems)
        .where(eq(s.quoteItems.quoteId, quote.id));
      const itemNo = (last?.max ?? 0) + 1;
      if (itemNo > 99)
        throw new ApiError(
          400,
          'VALIDATION_FAILED',
          '품목 번호는 99까지입니다',
        );
      const options = this.validateOptions(this.options(patch), policy, itemNo);
      await tx.insert(s.quoteItems).values({
        id: uuidv7(),
        quoteId: quote.id,
        itemNo,
        fileId: files.get(patch.fileId)!.id,
        ...options,
        layerHeightMm: options.layerHeightMm?.toFixed(2) ?? null,
        requestedMaterialText: patch.requestedMaterialText ?? null,
        requestedFinishText: patch.requestedFinishText ?? null,
      });
      await tx
        .update(s.quotes)
        .set({ updatedAt: new Date() })
        .where(eq(s.quotes.id, quote.id));
      await this.applyStoredSpec(tx, quote, policy, itemNo);
      return { itemNo };
    });
  }
  async replaceItemFile(
    request: Request,
    quoteNo: string,
    itemNo: number,
    body: unknown,
  ) {
    const actor = await this.auth.authenticate(request);
    await this.db.transaction((tx) => this.ownedQuote(tx, actor, quoteNo));
    const input = parseBody(itemFileSchema, body);
    return this.db.transaction(async (tx) => {
      await this.lockActor(tx, actor);
      const files = await this.files(tx, actor, [
        { id: input.fileId, kind: 'MODEL' },
      ]);
      const quote = await this.ownedQuote(tx, actor, quoteNo, true);
      this.editable(quote);
      const [item] = await tx
        .update(s.quoteItems)
        .set({ fileId: files.get(input.fileId)!.id })
        .where(
          and(
            eq(s.quoteItems.quoteId, quote.id),
            eq(s.quoteItems.itemNo, itemNo),
            isNull(s.quoteItems.removedAt),
          ),
        )
        .returning({ id: s.quoteItems.id });
      if (!item) throw notFound();
      const [updated] = await tx
        .update(s.quotes)
        .set({ updatedAt: new Date() })
        .where(eq(s.quotes.id, quote.id))
        .returning();
      if (!updated) throw notFound();
      // 바꾼 파일 이름의 사양서 값을 그 품목에 넣는다 (2차 QA 39)
      await this.applyStoredSpec(tx, updated, await this.policy(tx), itemNo);
      return this.response(tx, updated);
    });
  }
  /**
   * 품목을 뺀다. 마지막 품목이면 견적도 지운다(2026-11-14 2차 QA 6번).
   * keepQuote면 빈 DRAFT로 남긴다: 확정 전 말로 만든 모델이 이 견적 화면에만 있어 견적을 지우면 함께 사라진다
   */
  async removeItem(
    request: Request,
    quoteNo: string,
    itemNo: number,
    options: { keepQuote?: boolean } = {},
  ) {
    return this.mutateDraft(request, quoteNo, async (tx, quote) => {
      const [item] = await tx
        .select({ id: s.quoteItems.id })
        .from(s.quoteItems)
        .where(
          and(
            eq(s.quoteItems.quoteId, quote.id),
            eq(s.quoteItems.itemNo, itemNo),
            isNull(s.quoteItems.removedAt),
          ),
        )
        .for('update');
      if (!item) throw notFound();
      const now = new Date();
      await tx
        .update(s.quoteItems)
        .set({ removedAt: now })
        .where(eq(s.quoteItems.id, item.id));
      const [remaining] = await tx
        .select({ id: s.quoteItems.id })
        .from(s.quoteItems)
        .where(
          and(
            eq(s.quoteItems.quoteId, quote.id),
            isNull(s.quoteItems.removedAt),
          ),
        )
        .limit(1);
      if (!remaining && !options.keepQuote) {
        const discarded = await this.discardQuote(tx, quote);
        return this.response(tx, discarded);
      }
      const [updated] = await tx
        .update(s.quotes)
        .set({ updatedAt: now })
        .where(eq(s.quotes.id, quote.id))
        .returning();
      if (!updated) throw notFound();
      return this.response(tx, updated);
    });
  }
  async discard(request: Request, quoteNo: string) {
    await this.mutateDraft(
      request,
      quoteNo,
      async (tx, quote) => {
        await this.discardQuote(tx, quote);
      },
      (quote) => this.discardable(quote),
    );
  }
  private async discardQuote(tx: Tx, quote: Quote): Promise<Quote> {
    const now = new Date();
    const [updated] = await tx
      .update(s.quotes)
      .set({ deletedAt: now, updatedAt: now })
      .where(eq(s.quotes.id, quote.id))
      .returning();
    if (!updated) throw notFound();
    // 사양서는 그 견적 전용이라 함께 삭제 처리한다 (ERD 4.5). 품목 파일은 다른 견적에 다시 담을 수 있어 둔다
    if (quote.specFileId)
      await tx
        .update(s.uploadedFiles)
        .set({ deletedAt: now })
        .where(
          and(
            eq(s.uploadedFiles.id, quote.specFileId),
            isNull(s.uploadedFiles.deletedAt),
          ),
        );
    // 모델을 기다리던 해석은 저장할 때 404로 롤백돼 IN_PROGRESS로 남는다. 버린 견적은 다시 해석하지 않으므로 지금 닫는다
    await abandonPendingInterprets(tx, [quote.id]);
    return updated;
  }
  async patchItem(
    request: Request,
    quoteNo: string,
    itemNo: number,
    body: unknown,
  ) {
    const actor = await this.auth.authenticate(request);
    return this.db.transaction(async (tx) => {
      await this.lockActor(tx, actor);
      const quote = await this.ownedQuote(tx, actor, quoteNo, true);
      this.editable(quote);
      const [item] = await tx
        .select()
        .from(s.quoteItems)
        .where(
          and(
            eq(s.quoteItems.quoteId, quote.id),
            eq(s.quoteItems.itemNo, itemNo),
            isNull(s.quoteItems.removedAt),
          ),
        )
        .for('update');
      if (!item) throw notFound();
      const patch = parseBody(optionPatchSchema, body);
      const options = this.validateOptions(
        this.options(patch, {
          materialCode: item.materialCode,
          quantity: item.quantity,
          finishCodes: item.finishCodes,
          layerHeightMm:
            item.layerHeightMm === null ? null : Number(item.layerHeightMm),
        }),
        await this.policy(tx),
        itemNo,
      );
      await tx
        .update(s.quoteItems)
        .set({
          ...options,
          layerHeightMm: options.layerHeightMm?.toFixed(2) ?? null,
          ...(patch.requestedMaterialText === undefined
            ? {}
            : { requestedMaterialText: patch.requestedMaterialText }),
          ...(patch.requestedFinishText === undefined
            ? {}
            : { requestedFinishText: patch.requestedFinishText }),
        })
        .where(eq(s.quoteItems.id, item.id));
      const [updated] = await tx
        .update(s.quotes)
        .set({ updatedAt: new Date() })
        .where(eq(s.quotes.id, quote.id))
        .returning();
      if (!updated) throw notFound();
      return this.response(tx, updated);
    });
  }
  async patchCommon(request: Request, quoteNo: string, body: unknown) {
    const actor = await this.auth.authenticate(request);
    // 잠글 사양서만 먼저 본다. 본문 검증 오류는 지금처럼 견적 상태 확인 뒤에 낸다
    const early = commonPatchSchema.safeParse(body).data;
    const patched = await this.db.transaction(async (tx) => {
      await this.lockActor(tx, actor);
      // 잠금 순서 주체 → 파일 → 견적. 사양서 독점 연결은 파일 행 배타 잠금으로 직렬화한다 (ERD 4.3)
      await this.lockSpecFileRow(tx, early?.specFileId);
      const quote = await this.ownedQuote(tx, actor, quoteNo, true);
      this.editable(quote);
      const patch = parseBody(commonPatchSchema, body);
      const spec = await this.patchedSpec(tx, actor, patch.specFileId);
      const previousSpecId = quote.specFileId;
      await this.assertSpecUnused(tx, spec, previousSpecId);
      const specChanged =
        spec !== undefined && (spec?.id ?? null) !== previousSpecId;
      const [updated] = await tx
        .update(s.quotes)
        .set({
          ...(specChanged ? { specFileId: spec?.id ?? null } : {}),
          ...(patch.customerNote === undefined
            ? {}
            : { customerNote: patch.customerNote }),
          ...(patch.requestedDueDate === undefined
            ? {}
            : {
                requestedDueDate: patch.requestedDueDate
                  ? new Date(patch.requestedDueDate)
                  : null,
              }),
          updatedAt: new Date(),
        })
        .where(eq(s.quotes.id, quote.id))
        .returning();
      if (!updated) throw notFound();
      // 바꾸거나 뺀 이전 사양서는 다시 쓸 수 없으므로 같은 트랜잭션에서 삭제 처리한다 (ERD 4.3)
      if (specChanged && previousSpecId)
        await tx
          .update(s.uploadedFiles)
          .set({ deletedAt: new Date() })
          .where(
            and(
              eq(s.uploadedFiles.id, previousSpecId),
              isNull(s.uploadedFiles.deletedAt),
            ),
          );
      return {
        response: await this.response(tx, updated),
        attached: specChanged && spec ? spec : null,
      };
    });
    // 새로 붙인 사양서를 읽어 조건에 넣는다. 글자 PDF는 수십 ms라 같은 요청에서 한다 (2차 QA 39)
    return patched.attached
      ? this.attachSpec(actor, patched.response, patched.attached)
      : patched.response;
  }
  /** 붙일 사양서의 파일 행을 견적보다 먼저 배타 잠금한다 */
  private async lockSpecFileRow(tx: Tx, specFileId: string | null | undefined) {
    if (specFileId) {
      await tx
        .select({ id: s.uploadedFiles.id })
        .from(s.uploadedFiles)
        .where(eq(s.uploadedFiles.publicId, specFileId))
        .for('update');
    }
  }
  /** 본문의 사양서: 파일 ID면 그 파일, null이면 빼기(null), 없으면 그대로(undefined) */
  private async patchedSpec(
    tx: Tx,
    actor: IntakeActor,
    specFileId: string | null | undefined,
  ): Promise<File | null | undefined> {
    let spec: File | null | undefined;
    if (specFileId)
      spec = (
        await this.files(tx, actor, [{ id: specFileId, kind: 'SPEC_DOC' }])
      ).get(specFileId)!;
    else if (specFileId === null) spec = null;
    return spec;
  }
  /** 새로 붙이는 사양서가 다른 견적에 이미 연결돼 있으면 거절한다 */
  private async assertSpecUnused(
    tx: Tx,
    spec: File | null | undefined,
    previousSpecId: string | null,
  ) {
    if (spec && spec.id !== previousSpecId) {
      const used = await tx
        .select({ id: s.quotes.id })
        .from(s.quotes)
        .where(eq(s.quotes.specFileId, spec.id));
      if (used.length)
        throw new ApiError(
          400,
          'VALIDATION_FAILED',
          '다른 견적에 연결된 사양서입니다',
        );
    }
  }
  /**
   * 새로 붙인 사양서를 전용 파싱으로 읽어 조건에 넣는다 (2차 QA 39, 방향 C. LLM 없음).
   * 글 뽑기는 잠금 밖에서 하고, 기록·적용은 견적 잠금 안에서 한다. 그사이 사양서가 바뀌었으면 버린다.
   * 붙이기는 이미 끝났으므로 여기서 실패해도 예외를 내지 않고 붙인 뒤의 응답을 돌려준다
   * (조건은 바뀌지 않고 고객이 고른다. 사양서는 운영자 확인 사유가 아니다)
   */
  private async attachSpec(
    actor: IntakeActor,
    attached: Awaited<ReturnType<QuoteIntakeService['response']>>,
    spec: File,
  ) {
    const text = await this.specParser.read(spec);
    try {
      return await this.db.transaction(async (tx) => {
        await this.lockActor(tx, actor);
        const quote = await this.ownedQuote(tx, actor, attached.quoteNo, true);
        if (quote.specFileId !== spec.id || quote.status !== 'DRAFT')
          return this.response(tx, quote);
        const policy = await this.policy(tx);
        const result = this.specParser.parse(text, policy, kstDate());
        await this.specParser.log(tx, quote.id, spec.id, text, result);
        return this.response(
          tx,
          await this.applySpec(tx, quote, policy, result),
        );
      });
    } catch {
      this.logger.warn('사양서 파싱 반영 실패');
      return attached;
    }
  }
  /** 사양서가 붙은 견적에 품목이 생기거나 파일이 바뀌면, 저장한 파싱 결과에서 그 파일의 값을 그 품목에만 넣는다 */
  private async applyStoredSpec(
    tx: Tx,
    quote: Quote,
    policy: Awaited<ReturnType<QuoteIntakeService['policy']>>,
    itemNo: number,
  ) {
    if (!quote.specFileId) return;
    const stored = await this.specParser.stored(tx, quote.specFileId);
    if (stored) await this.applySpec(tx, quote, policy, stored, itemNo);
  }
  /**
   * 파싱 결과를 품목(파일 이름별)과 희망 수령일에 덮어쓴다. 품목마다 지금 정책으로 다시 검사하고,
   * 맞지 않는 품목은 건너뛴다(한 품목 때문에 나머지를 버리지 않는다). 희망 수령일은 사양서를 붙일 때만,
   * 내일 이후 날짜만 넣는다(onlyItemNo가 있으면 그 품목만 넣고 수령일은 두지 않는다)
   */
  private async applySpec(
    tx: Tx,
    quote: Quote,
    policy: Awaited<ReturnType<QuoteIntakeService['policy']>>,
    result: SpecParseResult,
    onlyItemNo?: number,
  ): Promise<Quote> {
    if (result.status !== 'PARSED') return quote;
    const rows = await tx
      .select({ item: s.quoteItems, file: s.uploadedFiles })
      .from(s.quoteItems)
      .innerJoin(s.uploadedFiles, eq(s.uploadedFiles.id, s.quoteItems.fileId))
      .where(
        and(eq(s.quoteItems.quoteId, quote.id), isNull(s.quoteItems.removedAt)),
      )
      .orderBy(asc(s.quoteItems.itemNo));
    const matched = matchSpecRows(
      result.rows,
      rows.map(({ item, file }) => ({
        itemNo: item.itemNo,
        fileName: file.originalName ?? file.publicId,
      })),
    );
    let changed = false;
    for (const { item } of rows) {
      if (onlyItemNo !== undefined && item.itemNo !== onlyItemNo) continue;
      const row = matched.get(item.itemNo);
      if (!row) continue;
      let options: Options;
      try {
        options = this.validateOptions(
          specOptions(row, currentOptions(item), policy.materials),
          policy,
          item.itemNo,
        );
      } catch (error) {
        if (error instanceof ApiError) continue;
        throw error;
      }
      await tx
        .update(s.quoteItems)
        .set({
          ...options,
          layerHeightMm: options.layerHeightMm?.toFixed(2) ?? null,
        })
        .where(eq(s.quoteItems.id, item.id));
      changed = true;
    }
    const due = specDueDate(result, onlyItemNo);
    if (!changed && !due) return quote;
    const [updated] = await tx
      .update(s.quotes)
      .set({
        ...(due ? { requestedDueDate: new Date(due) } : {}),
        updatedAt: new Date(),
      })
      .where(eq(s.quotes.id, quote.id))
      .returning();
    return updated ?? quote;
  }
  async interpret(request: Request, quoteNo: string, body: unknown) {
    const actor = await this.auth.authenticate(request);
    await this.db.transaction((tx) => this.ownedQuote(tx, actor, quoteNo));
    const { text } = parseBody(interpretSchema, body);
    await this.rate.consume(`interpret:${actor.kind}:${actor.id}`, 20, 60);
    const reserved = await this.db.transaction(async (tx) => {
      await this.lockActor(tx, actor);
      const quote = await this.ownedQuote(tx, actor, quoteNo, true);
      this.editable(quote);
      const policy = await this.policy(tx);
      const snapshot = await this.snapshot(tx, quote);
      const logs = await tx
        .select()
        .from(s.aiCallLogs)
        .where(
          and(
            eq(s.aiCallLogs.quoteId, quote.id),
            eq(s.aiCallLogs.kind, 'INTERPRET'),
          ),
        )
        .orderBy(asc(s.aiCallLogs.round), asc(s.aiCallLogs.attemptNo));
      const pending = logs.filter((log) => log.error === 'IN_PROGRESS');
      if (
        pending.some(
          (log) => log.createdAt.getTime() > Date.now() - INTERPRET_PENDING_MS,
        )
      )
        throw new ApiError(
          409,
          'INTERPRET_IN_PROGRESS',
          '이 견적의 해석을 진행 중입니다',
        );
      if (pending.length) await abandonPendingInterprets(tx, [quote.id]);
      const lastRound = Math.max(0, ...logs.map((log) => log.round ?? 0));
      const history: IntakeInput['history'] = [
        ...new Map(logs.map((log) => [log.round, log])).values(),
      ].map((log, index, rounds) => ({
        round: log.round ?? 0,
        questions: logStateSchema.safeParse(log.result).data?.questions ?? [],
        answer: rounds[index + 1]?.inputText ?? text,
      }));
      const input: IntakeInput = {
        // 최신 답변을 과거 요청과 섞지 않는다. 최초 글은 별도 대화로 보존한다.
        text,
        today: kstDate(),
        items: snapshot.items,
        history: [
          ...([quote.requestText, logs[0]?.inputText].some(Boolean)
            ? [
                {
                  round: 0,
                  questions: [],
                  answer: [
                    ...new Set(
                      [quote.requestText, logs[0]?.inputText].filter(
                        (value): value is string =>
                          typeof value === 'string' && value.length > 0,
                      ),
                    ),
                  ].join('\n'),
                },
              ]
            : []),
          ...history,
        ],
        ...policy,
        keywordTexts: [
          quote.requestText,
          quote.customerNote,
          ...snapshot.keywordTexts,
        ].filter((value): value is string => value !== null),
      };
      // 앞 회차에서 Qwen이 "그 뜻이 아님"으로 본 곳(B-01)과, 판정한 모든 곳(다시 묻지 않는다)
      const keywordCleared = clearedKeys(logs.map((log) => log.result));
      const keywordJudged = judgedKeys(logs.map((log) => log.result));
      const flaggedKeywords = remainingKeywords(
        keywordHits(intakeTexts(input), input.keywords),
        keywordCleared,
        input.keywords,
      );
      if (lastRound >= policy.maxRounds) {
        const needsReview =
          quote.needsReview ||
          flaggedKeywords.length > 0 ||
          (quote.specFileId !== null &&
            !(await this.specs.cached(quote.specFileId)));
        await tx
          .update(s.quotes)
          .set({ needsReview })
          .where(eq(s.quotes.id, quote.id));
        return {
          quote: { ...quote, needsReview },
          input,
          ...snapshot,
          maxRounds: policy.maxRounds,
          round: lastRound,
          logId: null,
          keywordCleared: [...keywordCleared],
          keywordJudged: [...keywordJudged],
          flaggedKeywords,
          specFile: null,
        };
      }
      const logId = uuidv7();
      await tx.insert(s.aiCallLogs).values({
        id: logId,
        quoteId: quote.id,
        kind: 'INTERPRET',
        round: lastRound + 1,
        attemptNo: 1,
        inputText: maskIntakeLog(text),
        inputFileId: null,
        promptVersion: PROMPT_VERSION,
        error: 'IN_PROGRESS',
      });
      // 사양서 파일 행. 전사는 잠금 밖에서 한다 (F1-04)
      const [specFile] = quote.specFileId
        ? await tx
            .select({
              id: s.uploadedFiles.id,
              storageKey: s.uploadedFiles.storageKey,
              sizeBytes: s.uploadedFiles.sizeBytes,
              deletedAt: s.uploadedFiles.deletedAt,
              purgedAt: s.uploadedFiles.purgedAt,
            })
            .from(s.uploadedFiles)
            .where(eq(s.uploadedFiles.id, quote.specFileId))
        : [];
      return {
        quote,
        input,
        ...snapshot,
        maxRounds: policy.maxRounds,
        round: lastRound + 1,
        logId,
        keywordCleared: [...keywordCleared],
        keywordJudged: [...keywordJudged],
        flaggedKeywords,
        specFile: specFile ?? null,
      };
    });
    if (!reserved.logId)
      return {
        ...emptyProposal(reserved.input),
        flaggedKeywords: reserved.flaggedKeywords,
        manualInputRequired: true,
        needsReview: reserved.quote.needsReview,
        needs_review: reserved.quote.needsReview,
        round: reserved.round,
        baseVersion: reserved.baseVersion,
        roundLimitReached: true,
        specUnreviewed:
          reserved.quote.specFileId !== null &&
          !(await this.specs.cached(reserved.quote.specFileId)),
      };
    // 이 await 동안 DB 트랜잭션·견적 잠금을 유지하지 않는다.
    const { specFile } = reserved;
    let reading: SpecReading | null = null;
    if (specFile)
      reading =
        specFile.deletedAt || specFile.purgedAt
          ? { status: 'UNREAD', reason: 'SPEC_DELETED' }
          : await this.specs.read(reserved.quote.id, specFile);
    const specPages = reading?.status === 'READ' ? reading.pages : null;
    const parsedInput: IntakeInput = specPages
      ? {
          ...reserved.input,
          specPages: specPages.map(({ page, text }) => ({ page, text })),
        }
      : reserved.input;
    const parsed = await this.ai.parseOrderRequest(parsedInput);
    // 걸린 키워드만 Qwen이 주변 글로 판정한다(B-01). 걸린 것이 없으면 부르지 않는다
    const keywords = await reviewKeywords(
      this.keywordJudge,
      intakeTexts(parsedInput),
      parsedInput.keywords,
      new Set(reserved.keywordCleared),
      new Set(reserved.keywordJudged),
    );
    const result = { ...parsed, flaggedKeywords: keywords.flaggedKeywords };
    // 사양서가 붙어 있는데 읽지 못했으면 지금처럼 검토로 보낸다
    const specUnreviewed = specFile !== null && specPages === null;
    return this.db.transaction(async (tx) => {
      await this.lockActor(tx, actor);
      const quote = await this.ownedQuote(tx, actor, quoteNo, true);
      this.editable(quote);
      const latest = await this.snapshot(tx, quote);
      // 기다리는 동안 다음 해석이 이 회차를 포기로 닫았으면 늦은 결과로 그 기록을 덮지 않는다.
      // 견적 잠금 안에서 확인하므로 포기 처리(같은 잠금)와 엇갈리지 않는다 (MR !148 리뷰 P3)
      const [own] = await tx
        .select({ error: s.aiCallLogs.error })
        .from(s.aiCallLogs)
        .where(eq(s.aiCallLogs.id, reserved.logId));
      if (own?.error !== 'IN_PROGRESS')
        return {
          ...emptyProposal({ ...reserved.input, items: latest.items }),
          manualInputRequired: true,
          needsReview: quote.needsReview,
          needs_review: quote.needsReview,
          round: reserved.round,
          baseVersion: latest.baseVersion,
          stale: true,
          specUnreviewed,
        };
      const stale = latest.baseVersion !== reserved.baseVersion;
      const needsReview = shouldReviewIntake({
        alreadyNeedsReview: quote.needsReview,
        specUnreviewed,
        round: reserved.round,
        maxRounds: reserved.maxRounds,
        proposal: result,
        manualInputRequired: result.manualInputRequired,
        stale,
      });
      const publicResult = stale
        ? emptyProposal({ ...reserved.input, items: latest.items })
        : result;
      const questions = publicResult.questions.map(maskIntakeLog);
      for (const attempt of result.attempts) {
        const record = {
          quoteId: quote.id,
          kind: 'INTERPRET' as const,
          round: reserved.round,
          attemptNo: attempt.attemptNo,
          inputText: maskIntakeLog(text),
          rawOutput: maskIntakeLog(attempt.rawOutput),
          // 이 회차에 실제로 넘긴 사양서 (ERD: 글만 해석했으면 null)
          inputFileId: specPages ? specFile!.id : null,
          result: {
            questions,
            flaggedKeywords: result.flaggedKeywords,
            // 회차 한도·견적 받기가 Qwen을 다시 부르지 않고 읽는 판정(keyword-context.ts)
            keywordChecks: keywords.keywordChecks,
            keywordJudge: keywords.keywordJudge,
            manualInputRequired: result.manualInputRequired || stale,
            stale,
            specUnreviewed,
            ...(reading?.status === 'UNREAD'
              ? { specReadError: reading.reason }
              : {}),
            // needsReview 갱신은 updatedAt을 바꾸지 않으므로 응답·재조회의 baseVersion과 같다
            baseVersion: latest.baseVersion,
          },
          schemaValid: attempt.schemaValid,
          model: attempt.model,
          promptVersion: PROMPT_VERSION,
          latencyMs: attempt.latencyMs,
          error: attempt.error,
        };
        if (attempt.attemptNo === 1)
          await tx
            .update(s.aiCallLogs)
            .set(record)
            .where(eq(s.aiCallLogs.id, reserved.logId));
        else await tx.insert(s.aiCallLogs).values({ id: uuidv7(), ...record });
      }
      await tx
        .update(s.quotes)
        .set({ needsReview })
        .where(eq(s.quotes.id, quote.id));
      // rawOutput·내부 UUID·호출 세부 정보는 고객 응답에 내보내지 않는다.
      return {
        items: publicResult.items,
        common: publicResult.common,
        missing: publicResult.missing,
        conflicts: publicResult.conflicts,
        questions: publicResult.questions,
        flaggedKeywords: result.flaggedKeywords,
        unboundCandidates: publicResult.unboundCandidates,
        manualInputRequired: result.manualInputRequired || stale,
        needsReview,
        needs_review: needsReview,
        round: reserved.round,
        baseVersion: latest.baseVersion,
        stale,
        specUnreviewed,
      };
    });
  }
}

function newOptions(): Options {
  return {
    materialCode: null,
    quantity: null,
    finishCodes: [],
    layerHeightMm: null,
  };
}
