import { HttpStatus, Injectable } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { publicId } from '../auth/auth-crypto';
import type { AuthUser } from '../auth/auth.guard';
import { ApiError } from '../common/api-error';
import type { Tx } from '../common/idempotency.service';
import { uuidv7 } from '../common/uuid';
import {
  analysisJobs,
  exhibits,
  meshAnalyses,
  uploadedFiles,
} from '../db/schema';
import { dfmEvaluationOptions } from '../dfm/dfm-check-setting';
import {
  ANALYZER_VERSION,
  analysisSettingsFor,
  enqueueAnalysis,
} from '../files/analysis-request';
import { resolveQuoteAnalysis, type QuoteItem } from '../quotes/quote-analysis';
import {
  calculateQuoteResult,
  validateQuoteOptions,
} from '../quotes/quote-calculation';
import { QuoteRagService } from '../quotes/quote-rag.service';
import {
  activeQuotePolicy,
  analysisCandidates,
  quoteClock,
} from '../quotes/quote.repository';
import {
  newObjectKey,
  ObjectStorage,
  StorageUnavailableError,
} from '../storage/object-storage';
import { orderable, quoteDefaults, type Exhibit } from './exhibit-record';
import type { ExhibitDonationEstimate } from './exhibits.schema';

/**
 * 고객 복사본과 구분한다. 작품 원본을 지우지 않도록 분석용 파일도 별도 복사한다.
 * 이 파일의 분석이 만든 화면용 미리보기 메시를 공개 작품 3D로도 쓴다 (S15P31D110-452)
 */
export const exhibitAnalysisSource = (modelKey: string) =>
  `exhibit-estimate:${modelKey}`;
const analysisSource = exhibitAnalysisSource;
const unavailable = (
  reason: Extract<ExhibitDonationEstimate, { status: 'UNAVAILABLE' }>['reason'],
): ExhibitDonationEstimate => ({ status: 'UNAVAILABLE', reason });

@Injectable()
export class ExhibitEstimateService {
  constructor(
    private readonly storage: ObjectStorage,
    private readonly rag: QuoteRagService,
  ) {}

  /**
   * 운영자가 모델·기본 조건을 저장할 때만 분석을 요청한다. 공개 조회는 작업을 만들지 않는다.
   * 공개 작품 3D(저작권 확인한 모델)가 이 분석의 화면용 미리보기를 쓰므로, 기본 조건이 없어도 모델과 저작권 확인만
   * 있으면 분석한다. 금액 계산(read)은 그대로 주문 가능한 작품만 (S15P31D110-452)
   */
  async prepare(tx: Tx, row: Exhibit, user: AuthUser) {
    if (row.modelKey === null || row.rightsConfirmedAt === null) return;
    const modelKey = row.modelKey;
    const uploadKey = analysisSource(modelKey);
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${uploadKey}, 0))`,
    );
    const [kept] = await tx
      .select()
      .from(uploadedFiles)
      .where(
        and(
          eq(uploadedFiles.uploadKey, uploadKey),
          isNull(uploadedFiles.deletedAt),
        ),
      );
    if (kept) {
      const [job] = kept.currentAnalysisJobId
        ? await tx
            .select()
            .from(analysisJobs)
            .where(eq(analysisJobs.id, kept.currentAnalysisJobId))
        : [];
      // 성공한 결과의 설정이 지금 보낼 설정과 다르면(화면용 미리보기 없는 옛 분석, 면 수 변경) 다시 분석한다
      // → 작품을 다시 저장하면 복구된다 (S15P31D110-452, !475 리뷰 P3)
      const [mesh] =
        job?.status === 'SUCCEEDED' && job.meshAnalysisId
          ? await tx
              .select({ settingsHash: meshAnalyses.settingsHash })
              .from(meshAnalyses)
              .where(eq(meshAnalyses.id, job.meshAnalysisId))
          : [];
      const outdated =
        job?.analyzerVersion !== ANALYZER_VERSION ||
        job.status !== 'SUCCEEDED' ||
        mesh?.settingsHash !== analysisSettingsFor(kept).settingsHash;
      if (
        kept.storageKey &&
        (!job || !['QUEUED', 'RUNNING'].includes(job.status)) &&
        outdated
      ) {
        await enqueueAnalysis(
          tx,
          {
            id: kept.id,
            storageKey: kept.storageKey,
            unit: 'MM',
            uploadKey: kept.uploadKey,
          },
          'UPLOAD',
        );
      }
      return;
    }
    const format = modelKey.endsWith('.obj') ? 'OBJ' : 'STL';
    const storageKey = newObjectKey('files', format);
    if (!(await this.storage.copy(modelKey, storageKey)))
      throw new ApiError(
        409,
        'UPLOAD_NOT_FOUND',
        '작품 모델을 확인할 수 없습니다',
      );
    const object = await this.storage.head(storageKey);
    if (!object) throw new StorageUnavailableError();
    const id = uuidv7();
    await tx.insert(uploadedFiles).values({
      id,
      publicId: publicId('fil'),
      ownerId: user.id,
      kind: 'MODEL',
      format,
      originalName: `exhibit-${row.number}.${format.toLowerCase()}`,
      uploadKey,
      storageKey,
      sizeBytes: object.sizeBytes,
      unit: 'MM',
      status: 'UPLOADED',
    });
    await enqueueAnalysis(
      tx,
      { id, storageKey, unit: 'MM', uploadKey },
      'UPLOAD',
    );
  }

  /** 견적·주문을 저장하지 않고 현재 정책·DFM·RAG로 기본 조건 1개의 부가세 포함 금액을 계산한다. */
  async read(tx: Tx, number: number): Promise<ExhibitDonationEstimate> {
    const [row] = await tx
      .select()
      .from(exhibits)
      .where(and(eq(exhibits.number, number), isNull(exhibits.hiddenAt)))
      .for('share');
    if (!row) throw new ApiError(404, 'NOT_FOUND', '작품을 찾을 수 없습니다');
    if (!row.modelKey) return unavailable('MODEL_MISSING');
    if (!orderable(row)) return unavailable('CONDITIONS_UNAVAILABLE');
    const [file] = await tx
      .select()
      .from(uploadedFiles)
      .where(
        and(
          eq(uploadedFiles.uploadKey, analysisSource(row.modelKey)),
          isNull(uploadedFiles.deletedAt),
        ),
      )
      .for('share');
    if (file?.status !== 'UPLOADED') return unavailable('ANALYSIS_REQUIRED');
    const { policy } = await activeQuotePolicy(tx);
    const defaults = quoteDefaults(row)!;
    const item: QuoteItem = {
      id: file.id,
      quoteId: file.id, // 계산 문맥에만 사용하며 견적·품목을 저장하지 않는다.
      fileId: file.id,
      itemNo: 1,
      ...defaults,
      layerHeightMm: row.defaultLayerHeightMm,
      quantity: 1,
      requestedMaterialText: null,
      requestedFinishText: null,
      draftOptions: null,
      addedAt: file.createdAt,
      removedAt: null,
    };
    let options: ReturnType<typeof validateQuoteOptions>;
    try {
      options = validateQuoteOptions(policy, item, false);
    } catch (error) {
      if (error instanceof ApiError && error.status === HttpStatus.BAD_REQUEST)
        return unavailable('CONDITIONS_UNAVAILABLE');
      throw error;
    }
    if (!options) return unavailable('CONDITIONS_UNAVAILABLE');
    const candidates = await analysisCandidates(tx, [file.id]);
    const [current] = file.currentAnalysisJobId
      ? await tx
          .select()
          .from(analysisJobs)
          .where(eq(analysisJobs.id, file.currentAnalysisJobId))
      : [];
    const { selected, pending, job } = resolveQuoteAnalysis(
      policy,
      item,
      file,
      current,
      candidates,
      await dfmEvaluationOptions(tx),
    );
    if (!selected.complete || !selected.analysis) {
      return pending
        ? { status: 'PREPARING' }
        : unavailable('ANALYSIS_REQUIRED');
    }
    const rag = await this.rag.search(
      tx,
      selected.analysis,
      options.material.code,
      policy.settings.RAG.top_k,
    );
    const { date } = await quoteClock(tx);
    const result = calculateQuoteResult(
      policy,
      date,
      null,
      [
        {
          item,
          file,
          analysis: selected.analysis,
          analysisComplete: true,
          dfm: selected.dfm,
          analysisStatus: job?.status ?? null,
          rag,
        },
      ],
      false,
      [],
    );
    if (
      result.summary.partial ||
      result.reasons.length ||
      result.summary.totalWithVat <= 0
    )
      return unavailable('REVIEW_REQUIRED');
    return {
      status: 'READY',
      amountKrw: result.summary.totalWithVat,
      quantity: 1,
      vatIncluded: true,
      materialName: options.material.name,
      finishNames: result.items[0]!.line!.finishes.concat(
        result.items[0]!.line!.lineFinishes,
      ).map(
        (finish) =>
          policy.finishes.find((entry) => entry.code === finish.code)!.name,
      ),
      layerHeightMm: options.layer,
    };
  }
}
