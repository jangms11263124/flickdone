import { randomBytes } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { Request } from 'express';
import type { z } from 'zod';
import { AuthKeys, publicId } from '../auth/auth-crypto';
import { RateLimitService } from '../auth/rate-limit.service';
import { ApiError } from '../common/api-error';
import { uuidv7 } from '../common/uuid';
import { parseBody } from '../common/validation';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { exhibits } from '../db/schema';
import {
  ObjectStorage,
  SIGNED_URL_TTL_SECONDS,
} from '../storage/object-storage';
import {
  AUDIO_CONTENT_TYPE,
  MAX_AUDIO_BYTES,
  numberParamSchema,
  type audioCompleteRequestSchema,
  type audioUrlRequestSchema,
  type exhibitCreateSchema,
  type exhibitPatchSchema,
} from './exhibits.schema';

/** 공개 조회 IP당 한도. 전시장 와이파이 하나에 방문자가 몰려도 넉넉하게 */
const PUBLIC_IP_LIMIT = { count: 120, windowSeconds: 60 };

type Exhibit = typeof exhibits.$inferSelect;

const notFound = () =>
  new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', '작품을 찾을 수 없습니다');
const tooLarge = () =>
  new ApiError(
    HttpStatus.PAYLOAD_TOO_LARGE,
    'FILE_TOO_LARGE',
    '20MB 이하 MP3만 올릴 수 있습니다',
  );

/** 번호 unique에 걸리면 409. 숨긴 작품 번호도 포함 */
async function numberGuard<T>(write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (error) {
    const cause = (
      error as { cause?: { code?: unknown; constraint?: unknown } }
    )?.cause;
    if (
      cause?.code === '23505' &&
      cause.constraint === 'exhibits_number_unique'
    )
      throw new ApiError(
        HttpStatus.CONFLICT,
        'EXHIBIT_NUMBER_TAKEN',
        '이미 쓰는 작품 번호입니다(숨긴 작품 포함)',
      );
    throw error;
  }
}

function adminView(row: Exhibit) {
  return {
    exhibitId: row.publicId,
    number: row.number,
    title: row.title,
    description: row.description,
    hasAudio: row.audioKey !== null,
    hidden: row.hiddenAt !== null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** docs/api.md 15장: 번호로 작품 설명·녹음 듣기, 운영자 등록·수정·음성 올리기 */
@Injectable()
export class ExhibitsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly storage: ObjectStorage,
    private readonly rate: RateLimitService,
    private readonly keys: AuthKeys,
  ) {}

  /** GET /exhibits/{number}: 로그인 없음. 없는 번호와 숨긴 작품은 똑같이 404 */
  async findPublic(request: Request, params: unknown) {
    await this.rate.consume(
      `exhibit:IP:${this.keys.subjectHash(request.ip ?? 'unknown')}`,
      PUBLIC_IP_LIMIT.count,
      PUBLIC_IP_LIMIT.windowSeconds,
    );
    const { number } = parseBody(numberParamSchema, params);
    const [row] = await this.db
      .select()
      .from(exhibits)
      .where(and(eq(exhibits.number, number), isNull(exhibits.hiddenAt)));
    if (!row) throw notFound();
    const audioUrl = row.audioKey
      ? await this.storage.presignGet(row.audioKey, {
          contentType: AUDIO_CONTENT_TYPE,
          fileName: `${row.number}.mp3`,
        })
      : null;
    return {
      number: row.number,
      title: row.title,
      description: row.description,
      audioUrl,
    };
  }

  async list() {
    const rows = await this.db
      .select()
      .from(exhibits)
      .orderBy(asc(exhibits.number));
    return { items: rows.map(adminView) };
  }

  async create(body: z.infer<typeof exhibitCreateSchema>) {
    const [row] = await numberGuard(
      this.db
        .insert(exhibits)
        .values({ id: uuidv7(), publicId: publicId('exh'), ...body })
        .returning(),
    );
    return adminView(row!);
  }

  async update(exhibitId: string, body: z.infer<typeof exhibitPatchSchema>) {
    const { hidden, ...fields } = body;
    const hiddenAt =
      hidden === undefined ? {} : { hiddenAt: hidden ? sql`now()` : null };
    const [row] = await numberGuard(
      this.db
        .update(exhibits)
        .set({ ...fields, ...hiddenAt, updatedAt: sql`now()` })
        .where(eq(exhibits.publicId, exhibitId))
        .returning(),
    );
    if (!row) throw notFound();
    return adminView(row);
  }

  /** 5분짜리 서명 PUT. 최종 키에 바로 올린다(복사 없음). complete 전까지 작품과 연결하지 않는다 */
  async audioUploadUrl(
    exhibitId: string,
    body: z.infer<typeof audioUrlRequestSchema>,
  ) {
    if (body.sizeBytes > MAX_AUDIO_BYTES) throw tooLarge();
    await this.find(exhibitId);
    // shortcut: complete하지 않았거나 교체된 옛 음성 객체는 남는다(고아 정리 대상 아님), 쌓이면 exhibits/ 정리 추가
    const uploadKey = `exhibits/${randomBytes(16).toString('hex')}.mp3`;
    const expiresAt = new Date(Date.now() + SIGNED_URL_TTL_SECONDS * 1000);
    const uploadUrl = await this.storage.presignPut(uploadKey, {
      contentType: AUDIO_CONTENT_TYPE,
      sizeBytes: body.sizeBytes,
    });
    return {
      uploadKey,
      uploadUrl,
      contentType: AUDIO_CONTENT_TYPE,
      expiresAt: expiresAt.toISOString(),
    };
  }

  /** 올라간 객체의 형식·크기를 다시 확인하고 작품에 연결한다. 이전 음성은 바로 교체 */
  async completeAudio(
    exhibitId: string,
    body: z.infer<typeof audioCompleteRequestSchema>,
  ) {
    await this.find(exhibitId);
    const object = await this.storage.head(body.uploadKey);
    if (!object)
      throw new ApiError(
        HttpStatus.CONFLICT,
        'UPLOAD_NOT_FOUND',
        '음성 파일 업로드가 끝나지 않았습니다',
      );
    if (object.contentType !== AUDIO_CONTENT_TYPE)
      throw new ApiError(
        HttpStatus.BAD_REQUEST,
        'UNSUPPORTED_FILE_FORMAT',
        'MP3 파일만 올릴 수 있습니다',
      );
    if (object.sizeBytes > MAX_AUDIO_BYTES) throw tooLarge();
    const [row] = await this.db
      .update(exhibits)
      .set({ audioKey: body.uploadKey, updatedAt: sql`now()` })
      .where(eq(exhibits.publicId, exhibitId))
      .returning();
    if (!row) throw notFound();
    return adminView(row);
  }

  private async find(exhibitId: string): Promise<Exhibit> {
    const [row] = await this.db
      .select()
      .from(exhibits)
      .where(eq(exhibits.publicId, exhibitId));
    if (!row) throw notFound();
    return row;
  }
}
