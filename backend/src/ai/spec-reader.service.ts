import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { uuidv7 } from '../common/uuid';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import * as s from '../db/schema';
import { ObjectStorage } from '../storage/object-storage';
import { maskIntakeLog } from './intake-log';
import {
  MAX_SPEC_BYTES,
  SPEC_PROMPT_VERSION,
  SpecReadError,
  splitPages,
  type SpecPage,
} from './spec-document';
import { renderSpec } from './spec-renderer';
import { SpecTranscriber } from './spec-transcriber';

export type SpecReading =
  { status: 'READ'; pages: SpecPage[] } | { status: 'UNREAD'; reason: string };

const dimensionsSchema = z
  .strictObject({
    x: z.number().positive(),
    y: z.number().positive(),
    z: z.number().positive(),
    quote: z.string(),
  })
  .nullable();
const storedPagesSchema = z.strictObject({
  pages: z
    .array(
      z.strictObject({
        page: z.number().int().min(1),
        text: z.string(),
        dimensions: dimensionsSchema,
      }),
    )
    .min(1),
});
// 모델 예외 메시지에는 주소·키가 섞일 수 있어 알려진 코드만 남긴다
const KNOWN_MODEL_ERRORS = new Set([
  'MODEL_DISABLED',
  'MODEL_NOT_CONFIGURED',
  'MODEL_CALL_LIMIT',
  'MODEL_QUEUE_TIMEOUT',
  'MODEL_HTTP_FAILED',
]);

/**
 * 사양서 파일 → 쪽별 글(F1-04). 성공한 전사는 `ai_call_logs`(SPEC_READ, input_file_id)에
 * 가려서 저장하고 같은 파일의 다음 해석 회차에서 다시 쓴다. 사양서 파일은 견적 1건 전용이고
 * 바뀌지 않으므로(교체는 새 파일) 파일 ID가 곧 캐시 키다. 실패는 저장하되 재사용하지 않는다.
 * DB 트랜잭션·잠금 밖에서 부른다(저장소·모델 호출 시간 동안 잠금을 잡지 않는다).
 */
@Injectable()
export class SpecReaderService {
  private readonly logger = new Logger(SpecReaderService.name);
  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly storage: ObjectStorage,
    private readonly transcriber: SpecTranscriber,
  ) {}

  /** 이 사양서의 성공한 전사. 없으면 null */
  async cached(fileId: string): Promise<SpecPage[] | null> {
    const [row] = await this.db
      .select({ result: s.aiCallLogs.result })
      .from(s.aiCallLogs)
      .where(
        and(
          eq(s.aiCallLogs.kind, 'SPEC_READ'),
          eq(s.aiCallLogs.inputFileId, fileId),
          eq(s.aiCallLogs.schemaValid, true),
        ),
      )
      .orderBy(desc(s.aiCallLogs.createdAt))
      .limit(1);
    const parsed = storedPagesSchema.safeParse(row?.result);
    return parsed.success ? parsed.data.pages : null;
  }

  async read(
    quoteId: string,
    file: { id: string; storageKey: string | null; sizeBytes: number | null },
  ): Promise<SpecReading> {
    const cached = await this.cached(file.id);
    if (cached) return { status: 'READ', pages: cached };
    let images;
    try {
      if (!file.storageKey) throw new SpecReadError('SPEC_UNREADABLE');
      if (file.sizeBytes !== null && file.sizeBytes > MAX_SPEC_BYTES)
        throw new SpecReadError('SPEC_TOO_LARGE');
      const bytes = await this.storage.read(file.storageKey, MAX_SPEC_BYTES);
      if (!bytes) throw new SpecReadError('SPEC_UNREADABLE');
      images = await renderSpec(bytes);
    } catch (error) {
      const reason = this.reasonOf(error);
      await this.log(quoteId, file.id, 1, {
        inputText: '[사양서, 이미지 변환 전 실패]',
        error: reason,
      });
      return { status: 'UNREAD', reason };
    }
    const inputText = `[사양서 ${images.length}쪽, 이미지·URL 로그 제외]`;
    let errors: string[] = [];
    for (let attemptNo = 1; attemptNo <= 2; attemptNo++) {
      const started = performance.now();
      let rawOutput = '';
      let model = 'unavailable';
      let latencyMs = 0;
      try {
        ({ rawOutput, model, latencyMs } = await this.transcriber.transcribe(
          images,
          errors,
        ));
        // 연락처 등을 가린 글만 저장하고 해석에 넘긴다(재사용 때도 같은 글)
        const pages = splitPages(
          maskIntakeLog(rawOutput),
          images.map((image) => image.page),
        );
        await this.log(quoteId, file.id, attemptNo, {
          inputText,
          rawOutput,
          result: { pages },
          schemaValid: true,
          model,
          latencyMs,
        });
        return { status: 'READ', pages };
      } catch (error) {
        const reason = this.reasonOf(error);
        errors = [
          reason === 'SPEC_PAGE_MISMATCH'
            ? `보낸 ${images.length}쪽을 ===PAGE_n=== 구분선으로 모두 전사하지 않음`
            : reason,
        ];
        await this.log(quoteId, file.id, attemptNo, {
          inputText,
          rawOutput,
          schemaValid: false,
          model,
          latencyMs: latencyMs || Math.round(performance.now() - started),
          error: reason,
        });
        if (reason !== 'SPEC_PAGE_MISMATCH' && reason !== 'MODEL_HTTP_FAILED')
          return { status: 'UNREAD', reason };
      }
    }
    return { status: 'UNREAD', reason: 'SPEC_PAGE_MISMATCH' };
  }

  private reasonOf(error: unknown): string {
    if (error instanceof SpecReadError) return error.code;
    if (error instanceof Error) {
      if (error.message === 'OBJECT_TOO_LARGE') return 'SPEC_TOO_LARGE';
      if (KNOWN_MODEL_ERRORS.has(error.message)) return error.message;
      if (error.name === 'StorageUnavailableError')
        return 'STORAGE_UNAVAILABLE';
    }
    return 'SPEC_READ_FAILED';
  }

  private async log(
    quoteId: string,
    fileId: string,
    attemptNo: number,
    entry: {
      inputText: string;
      rawOutput?: string;
      result?: Record<string, unknown>;
      schemaValid?: boolean;
      model?: string;
      latencyMs?: number;
      error?: string;
    },
  ) {
    try {
      await this.db.insert(s.aiCallLogs).values({
        id: uuidv7(),
        kind: 'SPEC_READ',
        quoteId,
        inputFileId: fileId,
        attemptNo,
        inputText: entry.inputText,
        rawOutput:
          entry.rawOutput === undefined ? null : maskIntakeLog(entry.rawOutput),
        result: entry.result ?? null,
        schemaValid: entry.schemaValid ?? false,
        model: entry.model ?? null,
        promptVersion: SPEC_PROMPT_VERSION,
        latencyMs: entry.latencyMs ?? null,
        error: entry.error ?? null,
      });
    } catch {
      // 기록 실패로 해석을 막지 않는다(해석 회차 기록은 따로 남는다)
      this.logger.warn('사양서 읽기 기록 저장 실패');
    }
  }
}
