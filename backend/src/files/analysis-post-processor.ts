import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Subscription } from 'rxjs';
import { loggableError } from '../common/api-exception.filter';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { PgListener } from '../db/pg-listener';
import { analysisJobs, meshAnalyses } from '../db/schema';
import { notifyQuotesUsingFile } from '../quotes/quote-events';
import { QuoteRagService } from '../quotes/quote-rag.service';

const EMBED_TIMEOUT_MS = 30_000; // 감시기 5의 재처리 간격(5분)보다 짧게

/**
 * 분석 완료 후처리 (docs/erd.md 3.13). 완료 신호는 모든 인스턴스가 받지만 post_process_started_at을 먼저 찍은
 * 한 곳만 임베딩을 만들고 그 파일을 쓰는 견적에 화면 신호를 보낸다. 끝내지 못한 작업은 감시기 5가 다시 맡긴다
 */
@Injectable()
export class AnalysisPostProcessor
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(AnalysisPostProcessor.name);
  private subscription: Subscription | undefined;
  private readonly inFlight = new Set<Promise<unknown>>();

  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly listener: PgListener,
    private readonly rag: QuoteRagService,
  ) {}

  onApplicationBootstrap(): void {
    this.subscription = this.listener
      .channel('analysis_events')
      .subscribe((jobId) => {
        const work = this.claim(jobId)
          .catch((error: unknown) =>
            this.logger.error(`분석 완료 후처리 실패: ${loggableError(error)}`),
          )
          .finally(() => this.inFlight.delete(work));
        this.inFlight.add(work);
      });
  }

  /** 하던 후처리는 DB 연결이 닫히기 전에 마친다 */
  async onModuleDestroy(): Promise<void> {
    this.subscription?.unsubscribe();
    await Promise.all(this.inFlight);
  }

  /** 끝난 작업의 후처리를 맡는다. 이미 다른 인스턴스(또는 같은 신호 두 번째)가 맡았으면 아무것도 안 함 */
  async claim(jobId: string): Promise<boolean> {
    const claimed = await this.db
      .update(analysisJobs)
      .set({ postProcessStartedAt: sql`now()` })
      .where(
        and(
          eq(analysisJobs.id, jobId),
          isNull(analysisJobs.postProcessStartedAt),
          sql`${analysisJobs.status} IN ('SUCCEEDED', 'FAILED')`,
        ),
      )
      .returning({ id: analysisJobs.id });
    if (claimed.length) await this.process(jobId);
    return claimed.length > 0;
  }

  /**
   * 맡은 작업의 후처리. 계산 가능한 결과(성공, 수리 실패 아님)에 활성 버전 임베딩이 없으면 트랜잭션 밖에서 만든다.
   * 만들지 못하면 화면 신호만 보내고 완료는 남기지 않는다 → 감시기 5가 다시
   */
  async process(jobId: string): Promise<void> {
    const [target] = await this.db
      .select({
        fileId: analysisJobs.fileId,
        status: analysisJobs.status,
        mesh: meshAnalyses,
      })
      .from(analysisJobs)
      .leftJoin(meshAnalyses, eq(meshAnalyses.id, analysisJobs.meshAnalysisId))
      .where(eq(analysisJobs.id, jobId));
    if (!target) return;
    const { mesh } = target;
    const embed =
      target.status === 'SUCCEEDED' &&
      mesh?.repairStatus !== 'FAILED' &&
      mesh?.features &&
      this.rag.needsEmbedding(mesh)
        ? { mesh, features: mesh.features }
        : null;
    const created = embed
      ? await this.rag.createEmbedding(
          embed.features,
          AbortSignal.timeout(EMBED_TIMEOUT_MS),
        )
      : null;
    await this.db.transaction(async (tx) => {
      if (embed && created)
        await this.rag.saveEmbedding(tx, embed.mesh, created);
      await notifyQuotesUsingFile(tx, target.fileId);
      if (!embed || created)
        await tx
          .update(analysisJobs)
          .set({ postProcessCompletedAt: sql`now()` })
          .where(
            and(
              eq(analysisJobs.id, jobId),
              isNull(analysisJobs.postProcessCompletedAt),
            ),
          );
    });
    if (embed && !created)
      this.logger.warn(
        `분석 작업 ${jobId} 임베딩 생성 실패, 감시기가 다시 처리`,
      );
  }
}
