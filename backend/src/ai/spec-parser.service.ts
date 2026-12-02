import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { uuidv7 } from '../common/uuid';
import type { Db } from '../db/drizzle.module';
import * as s from '../db/schema';
import { ObjectStorage } from '../storage/object-storage';
import { maskIntakeLog } from './intake-log';
import { MAX_SPEC_BYTES } from './spec-document';
import {
  parseSpecText,
  SPEC_PARSE_VERSION,
  specParseResultSchema,
  type SpecParsePolicy,
  type SpecParseResult,
} from './spec-parse';
import { SpecTextExtractor, type SpecText } from './spec-text';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
// 기록에 남기는 사양서 글 상한(운영자가 검토 화면의 AI 기록으로 본다). 8쪽 글자 PDF도 보통 이 안이다
const MAX_LOG_TEXT = 50_000;

export type SpecTextRead = SpecText & { ms: number };

/**
 * 사양서 전용 파싱 (2차 QA 39, 방향 C). LLM을 부르지 않는다.
 * 1) `read`: 잠금 밖에서 저장소의 원본을 읽어 쪽 글을 뽑는다.
 * 2) `parse`·`log`: 견적 잠금 안에서 정책으로 읽고 `ai_call_logs`(SPEC_READ, promptVersion `spec-parse-v1`, model `rules`)에 남긴다.
 *    가린 사양서 글은 inputText에 남긴다(검토 화면의 '사양서 판독' 기록). 사양서 글은 금지 키워드 검사도,
 *    운영자 확인도 하지 않는다(2026-11-14 결정).
 * 3) `stored`: 나중에 품목이 생기거나 파일이 바뀌면 저장한 결과를 다시 쓴다(파일을 다시 읽지 않는다).
 */
@Injectable()
export class SpecParserService {
  private readonly logger = new Logger(SpecParserService.name);
  constructor(
    private readonly storage: ObjectStorage,
    private readonly extractor: SpecTextExtractor,
  ) {}

  async read(file: {
    storageKey: string | null;
    sizeBytes: number | null;
  }): Promise<SpecTextRead> {
    const started = performance.now();
    const ms = () => Math.round(performance.now() - started);
    try {
      if (!file.storageKey)
        return {
          status: 'NO_TEXT',
          format: 'UNKNOWN',
          reason: 'SPEC_UNREADABLE',
          ms: ms(),
        };
      if (file.sizeBytes !== null && file.sizeBytes > MAX_SPEC_BYTES)
        return {
          status: 'NO_TEXT',
          format: 'UNKNOWN',
          reason: 'SPEC_TOO_LARGE',
          ms: ms(),
        };
      const bytes = await this.storage.read(file.storageKey, MAX_SPEC_BYTES);
      if (!bytes)
        return {
          status: 'NO_TEXT',
          format: 'UNKNOWN',
          reason: 'SPEC_UNREADABLE',
          ms: ms(),
        };
      return { ...(await this.extractor.extract(bytes)), ms: ms() };
    } catch (error) {
      // 저장소 예외 메시지에는 주소가 섞일 수 있어 남기지 않는다
      this.logger.warn('사양서 글 읽기 실패');
      const reason =
        error instanceof Error && error.message === 'OBJECT_TOO_LARGE'
          ? 'SPEC_TOO_LARGE'
          : 'SPEC_UNREADABLE';
      return { status: 'NO_TEXT', format: 'UNKNOWN', reason, ms: ms() };
    }
  }

  /** 뽑은 글 → 결과. 글이 없으면 UNREADABLE(조건은 고객이 고른다. 운영자 확인 사유는 아니다) */
  parse(
    text: SpecTextRead,
    policy: SpecParsePolicy,
    today: string,
  ): SpecParseResult {
    if (text.status !== 'TEXT')
      return {
        parserVersion: SPEC_PARSE_VERSION,
        status: 'UNREADABLE',
        source: { format: text.format, method: 'NONE', pages: 0 },
        rows: [],
        unmatched: [],
        errorCode: text.reason,
      };
    return {
      ...parseSpecText(text.pages, policy, today),
      source: { format: 'PDF', method: 'PDF_TEXT', pages: text.pages.length },
      errorCode: null,
    };
  }

  async log(
    tx: Tx,
    quoteId: string,
    fileId: string,
    text: SpecTextRead,
    result: SpecParseResult,
  ) {
    const body =
      text.status === 'TEXT'
        ? maskIntakeLog(text.pages.join('\f')).slice(0, MAX_LOG_TEXT)
        : `[사양서 글 없음: ${text.reason}]`;
    await tx.insert(s.aiCallLogs).values({
      id: uuidv7(),
      kind: 'SPEC_READ',
      quoteId,
      inputFileId: fileId,
      attemptNo: 1,
      inputText: body,
      rawOutput: null,
      result,
      // 글을 얻어 규칙으로 읽었으면 형식이 맞는 결과다(넣을 값이 없어도). 글이 없으면 실패
      schemaValid: result.status !== 'UNREADABLE',
      model: 'rules',
      promptVersion: SPEC_PARSE_VERSION,
      latencyMs: text.ms,
      error: result.errorCode,
    });
  }

  /** 이 사양서의 마지막 파싱 결과. 없거나 모양이 맞지 않으면 null */
  async stored(tx: Tx, fileId: string): Promise<SpecParseResult | null> {
    const [row] = await tx
      .select({ result: s.aiCallLogs.result })
      .from(s.aiCallLogs)
      .where(
        and(
          eq(s.aiCallLogs.kind, 'SPEC_READ'),
          eq(s.aiCallLogs.inputFileId, fileId),
          eq(s.aiCallLogs.promptVersion, SPEC_PARSE_VERSION),
        ),
      )
      .orderBy(desc(s.aiCallLogs.createdAt), desc(s.aiCallLogs.id))
      .limit(1);
    return specParseResultSchema.safeParse(row?.result).data ?? null;
  }
}
