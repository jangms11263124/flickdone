import { randomBytes } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { Request } from 'express';
import type { z } from 'zod';
import { QuoteIntakeService } from '../ai/quote-intake.service';
import { AuthKeys, publicId } from '../auth/auth-crypto';
import {
  AccessTokenAuthenticator,
  lockActor,
  type AuthUser,
} from '../auth/auth.guard';
import { RateLimitService } from '../auth/rate-limit.service';
import { ApiError } from '../common/api-error';
import { uuidv7 } from '../common/uuid';
import { parseBody } from '../common/validation';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { exhibits, uploadedFiles } from '../db/schema';
import { enqueueAnalysis } from '../files/analysis-request';
import { successfulResults } from '../files/analysis-results';
import {
  CONTENT_TYPES,
  newObjectKey,
  ObjectStorage,
  SIGNED_URL_TTL_SECONDS,
  StorageUnavailableError,
} from '../storage/object-storage';
import {
  EXHIBIT_ASSETS,
  numberParamSchema,
  type CompleteRequest,
  type ExhibitAsset,
  type exhibitCreateSchema,
  type exhibitPatchSchema,
  type UploadUrlRequest,
} from './exhibits.schema';
import { orderable, quoteDefaults, type Exhibit } from './exhibit-record';
import {
  ExhibitEstimateService,
  exhibitAnalysisSource,
} from './exhibit-estimate.service';

/**
 * 공개 조회 IP당 한도 (목록·상세 같은 버킷). 전시장 관람객은 같은 와이파이(같은 공인 IP)를 나눠 쓰므로
 * 사람당이 아니라 전시장 하나 기준: 관람객 100명이 1분에 몇 번씩 불러도 넘지 않게 (S15P31D110-386)
 */
export const PUBLIC_IP_LIMIT = { count: 600, windowSeconds: 60 };

const COLUMNS = {
  audio: 'audioKey',
  image: 'imageKey',
  model: 'modelKey',
} as const satisfies Record<ExhibitAsset, keyof Exhibit>;

const notFound = () =>
  new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', '작품을 찾을 수 없습니다');
const tooLarge = (asset: ExhibitAsset) =>
  new ApiError(
    HttpStatus.PAYLOAD_TOO_LARGE,
    'FILE_TOO_LARGE',
    `${EXHIBIT_ASSETS[asset].label}만 올릴 수 있습니다`,
  );
const notOrderable = () =>
  new ApiError(
    HttpStatus.CONFLICT,
    'EXHIBIT_NOT_ORDERABLE',
    '지금은 주문할 수 없는 작품입니다',
  );

/** 키의 확장자로 정한 Content-Type. 키는 assetKeyPattern을 통과한 것만 저장한다 */
function contentTypeOf(asset: ExhibitAsset, key: string): string {
  const extension = key.slice(key.lastIndexOf('.') + 1);
  const found = Object.entries(EXHIBIT_ASSETS[asset].types).find(
    ([, ext]) => ext === extension,
  );
  if (!found) throw new Error(`알 수 없는 작품 파일 키: ${key}`);
  return found[0];
}
const modelFormat = (key: string) => (key.endsWith('.obj') ? 'OBJ' : 'STL');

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
    artist: row.artist,
    description: row.description,
    hasAudio: row.audioKey !== null,
    hasImage: row.imageKey !== null,
    hasModel: row.modelKey !== null,
    quoteDefaults: quoteDefaults(row),
    rightsNote: row.rightsNote,
    rightsConfirmedAt: row.rightsConfirmedAt?.toISOString() ?? null,
    orderable: orderable(row),
    hidden: row.hiddenAt !== null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * docs/api.md 15장: 번호로 작품 설명·녹음 듣기, 사진·3D 모델 보기, 기본 조건으로 견적 만들기(회원),
 * 운영자 등록·수정·파일 올리기
 */
@Injectable()
export class ExhibitsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly storage: ObjectStorage,
    private readonly rate: RateLimitService,
    private readonly keys: AuthKeys,
    private readonly accessToken: AccessTokenAuthenticator,
    private readonly quotes: QuoteIntakeService,
    private readonly estimates: ExhibitEstimateService,
  ) {}

  /** GET /exhibits: 로그인 없음. 숨긴 작품 빼고 번호순, 사진 주소 포함 */
  async listPublic(request: Request) {
    await this.consumePublic(request);
    // shortcut: 쪽 나누기 없이 전부 서명한다(서명은 로컬 계산), 작품이 수백 개를 넘으면 쪽 나누기 추가
    const rows = await this.db
      .select()
      .from(exhibits)
      .where(isNull(exhibits.hiddenAt))
      .orderBy(asc(exhibits.number));
    const items = [];
    for (const row of rows)
      items.push({
        number: row.number,
        title: row.title,
        artist: row.artist,
        imageUrl: await this.sign(row, 'image'),
        orderable: orderable(row),
      });
    return { items };
  }

  /** GET /exhibits/{number}: 로그인 없음. 없는 번호와 숨긴 작품은 똑같이 404 */
  async findPublic(request: Request, params: unknown) {
    await this.consumePublic(request);
    const row = await this.visible(params);
    return {
      number: row.number,
      title: row.title,
      artist: row.artist,
      description: row.description,
      audioUrl: await this.sign(row, 'audio'),
      imageUrl: await this.sign(row, 'image'),
      // 저작권 확인 전·취소 뒤에는 주지 않는다 (MR !359 리뷰). 로그인 없이 번호만으로 부르므로 출력용 원본이 아니라
      // 작품 분석이 만든 화면용 미리보기(10만 면 STL, 분석 요청 displayPreviewFaces)만 준다. 아직 없으면 null (S15P31D110-452)
      ...(row.rightsConfirmedAt && row.modelKey
        ? await this.publicModel(row, row.modelKey)
        : { modelUrl: null, modelFormat: null }),
      orderable: orderable(row),
    };
  }

  async donationEstimate(request: Request, params: unknown) {
    await this.consumePublic(request);
    const { number } = parseBody(numberParamSchema, params);
    return this.db.transaction((tx) => this.estimates.read(tx, number));
  }

  /**
   * POST /exhibits/{number}/quote (회원 고객만): 작품 모델을 본인 MODEL 파일(mm)로 복사하고 형상 분석을 건 뒤,
   * 운영자 기본 조건(수량 1)으로 POST /quotes와 같은 DRAFT 견적을 만든다. 다음은 기존 견적 받기 흐름.
   * 같은 작품의 같은 모델을 이미 복사해 둔 파일이 있으면 다시 쓴다(분석도 재사용).
   * 견적 생성이 거절돼도(정책 변경·한도) 복사한 파일은 남고 다음 요청이 다시 쓴다
   */
  async quote(request: Request, params: unknown) {
    const user = await this.accessToken.authenticate(request);
    if (user.role !== 'CUSTOMER')
      throw new ApiError(
        HttpStatus.FORBIDDEN,
        'FORBIDDEN',
        '고객만 주문할 수 있습니다',
      );
    const row = await this.visible(params);
    const defaults = quoteDefaults(row);
    if (!orderable(row) || !defaults) throw notOrderable();
    const modelKey = row.modelKey!;
    const fileId = await this.db.transaction(async (tx) => {
      // 같은 고객이 연달아 눌러도 복사본을 하나만 만든다
      const lockKey = `exhibit-model:${user.id}:${modelKey}`;
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`,
      );
      await lockActor(tx, user);
      const [kept] = await tx
        .select({ publicId: uploadedFiles.publicId })
        .from(uploadedFiles)
        .where(
          and(
            eq(uploadedFiles.ownerId, user.id),
            eq(uploadedFiles.uploadKey, modelKey),
            isNull(uploadedFiles.deletedAt),
          ),
        );
      if (kept) return kept.publicId;
      const format = modelFormat(modelKey);
      // 작품 객체를 가리키지 않고 복사한다: 고객이 파일을 지우면 원본 삭제가 storageKey를 지운다
      const storageKey = newObjectKey('files', format);
      if (!(await this.storage.copy(modelKey, storageKey)))
        throw notOrderable();
      const copy = await this.storage.head(storageKey);
      if (!copy) throw new StorageUnavailableError();
      const newFileId = publicId('fil');
      const [file] = await tx
        .insert(uploadedFiles)
        .values({
          id: uuidv7(),
          publicId: newFileId,
          ownerId: user.id,
          kind: 'MODEL',
          format,
          originalName: `exhibit-${row.number}.${format.toLowerCase()}`,
          // 서명 PUT을 거치지 않으므로 출처(작품 모델 키)를 남긴다. 다시 쓰기 판단에도 쓴다
          uploadKey: modelKey,
          storageKey,
          sizeBytes: copy.sizeBytes,
          unit: 'MM',
          status: 'UPLOADED',
        })
        .returning();
      if (!file) throw new Error('작품 모델 파일 등록 실패');
      await enqueueAnalysis(
        tx,
        { id: file.id, storageKey, unit: 'MM', uploadKey: file.uploadKey },
        'UPLOAD',
      );
      return newFileId;
    });
    return this.quotes.create(request, {
      items: [{ fileId, quantity: 1, ...defaults }],
    });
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
    if (!row) throw new Error('전시를 저장하지 못했습니다');
    return adminView(row);
  }

  async update(
    exhibitId: string,
    body: z.infer<typeof exhibitPatchSchema>,
    user: AuthUser,
  ) {
    const { hidden, quoteDefaults: defaults, rightsNote, ...fields } = body;
    await this.find(exhibitId);
    const hiddenAt =
      hidden === undefined ? {} : { hiddenAt: hidden ? sql`now()` : null };
    const rights =
      rightsNote === undefined
        ? {}
        : { rightsNote, rightsConfirmedAt: rightsNote ? sql`now()` : null };
    const stored = defaults
      ? await this.quotes.checkOptions({ ...defaults, quantity: 1 })
      : null;
    const quote =
      defaults === undefined
        ? {}
        : {
            defaultMaterialCode: stored?.materialCode ?? null,
            defaultFinishCodes: stored?.finishCodes ?? [],
            defaultLayerHeightMm: stored?.layerHeightMm?.toFixed(2) ?? null,
          };
    const row = await this.db.transaction(async (tx) => {
      await lockActor(tx, user);
      const [updated] = await numberGuard(
        tx
          .update(exhibits)
          .set({
            ...fields,
            ...hiddenAt,
            ...rights,
            ...quote,
            updatedAt: sql`now()`,
          })
          .where(eq(exhibits.publicId, exhibitId))
          .returning(),
      );
      if (!updated) throw notFound();
      await this.estimates.prepare(tx, updated, user);
      return updated;
    });
    return adminView(row);
  }

  /** 5분짜리 서명 PUT. 최종 키에 바로 올린다(복사 없음). complete 전까지 작품과 연결하지 않는다 */
  async uploadUrl(
    exhibitId: string,
    asset: ExhibitAsset,
    body: UploadUrlRequest,
  ) {
    if (body.sizeBytes > EXHIBIT_ASSETS[asset].maxBytes) throw tooLarge(asset);
    await this.find(exhibitId);
    const extension = (EXHIBIT_ASSETS[asset].types as Record<string, string>)[
      body.contentType
    ];
    // shortcut: complete하지 않았거나 교체된 옛 작품 파일은 남는다(고아 정리 대상 아님), 쌓이면 exhibits/ 정리 추가
    const uploadKey = `exhibits/${randomBytes(16).toString('hex')}.${extension}`;
    const expiresAt = new Date(Date.now() + SIGNED_URL_TTL_SECONDS * 1000);
    const uploadUrl = await this.storage.presignPut(uploadKey, {
      contentType: body.contentType,
      sizeBytes: body.sizeBytes,
    });
    return {
      uploadKey,
      uploadUrl,
      contentType: body.contentType,
      expiresAt: expiresAt.toISOString(),
    };
  }

  /** 올라간 객체의 형식·크기를 다시 확인하고 작품에 연결한다. 이전 파일은 바로 교체 */
  async complete(
    exhibitId: string,
    asset: ExhibitAsset,
    body: CompleteRequest,
    user?: AuthUser,
  ) {
    await this.find(exhibitId);
    const object = await this.storage.head(body.uploadKey);
    if (!object)
      throw new ApiError(
        HttpStatus.CONFLICT,
        'UPLOAD_NOT_FOUND',
        '파일 업로드가 끝나지 않았습니다',
      );
    if (object.contentType !== contentTypeOf(asset, body.uploadKey))
      throw new ApiError(
        HttpStatus.BAD_REQUEST,
        'UNSUPPORTED_FILE_FORMAT',
        `${EXHIBIT_ASSETS[asset].label}만 올릴 수 있습니다`,
      );
    if (object.sizeBytes > EXHIBIT_ASSETS[asset].maxBytes)
      throw tooLarge(asset);
    const row = await this.db.transaction(async (tx) => {
      if (user) await lockActor(tx, user);
      const [updated] = await tx
        .update(exhibits)
        .set({ [COLUMNS[asset]]: body.uploadKey, updatedAt: sql`now()` })
        .where(eq(exhibits.publicId, exhibitId))
        .returning();
      if (!updated) throw notFound();
      if (asset === 'model' && user)
        await this.estimates.prepare(tx, updated, user);
      return updated;
    });
    return adminView(row);
  }

  private consumePublic(request: Request) {
    return this.rate.consume(
      `exhibit:IP:${this.keys.subjectHash(request.ip ?? 'unknown')}`,
      PUBLIC_IP_LIMIT.count,
      PUBLIC_IP_LIMIT.windowSeconds,
    );
  }

  /** 숨기지 않은 작품. 없는 번호와 같은 404 */
  private async visible(params: unknown): Promise<Exhibit> {
    const { number } = parseBody(numberParamSchema, params);
    const [row] = await this.db
      .select()
      .from(exhibits)
      .where(and(eq(exhibits.number, number), isNull(exhibits.hiddenAt)));
    if (!row) throw notFound();
    return row;
  }

  /** 공개 작품 3D: 작품 분석용 파일의 가장 최근 성공 결과의 화면용 미리보기 메시 (binary STL) */
  private async publicModel(
    row: Exhibit,
    modelKey: string,
  ): Promise<{ modelUrl: string | null; modelFormat: 'STL' | null }> {
    const [file] = await this.db
      .select({ id: uploadedFiles.id })
      .from(uploadedFiles)
      .where(
        and(
          eq(uploadedFiles.uploadKey, exhibitAnalysisSource(modelKey)),
          isNull(uploadedFiles.deletedAt),
        ),
      );
    const [latest] = file
      ? await successfulResults(this.db, file.id).limit(1)
      : [];
    const key = latest?.mesh.previewStorageKey;
    if (!key) return { modelUrl: null, modelFormat: null };
    return {
      modelUrl: await this.storage.presignGet(key, {
        contentType: CONTENT_TYPES.STL,
        fileName: `${row.number}.stl`,
      }),
      modelFormat: 'STL',
    };
  }

  /** 5분짜리 GET 주소. 파일이 없으면 null */
  private async sign(row: Exhibit, asset: ExhibitAsset) {
    const key = row[COLUMNS[asset]];
    if (!key) return null;
    return this.storage.presignGet(key, {
      contentType: contentTypeOf(asset, key),
      fileName: `${row.number}${key.slice(key.lastIndexOf('.'))}`,
    });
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
