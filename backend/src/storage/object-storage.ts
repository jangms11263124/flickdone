import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { ApiError } from '../common/api-error';
import type { Env } from '../config/env';
import type { fileFormat } from '../db/schema';

export type FileFormat = (typeof fileFormat.enumValues)[number];

/** 형식별 Content-Type. 서명 PUT·GET에 고정한다 (docs/erd.md 3.3) */
export const CONTENT_TYPES = {
  STL: 'model/stl',
  OBJ: 'model/obj',
  PDF: 'application/pdf',
  PNG: 'image/png',
  JPG: 'image/jpeg',
} as const satisfies Record<FileFormat, string>;

export const SIGNED_URL_TTL_SECONDS = 300;
/**
 * 고객·운영자가 모델 파일을 내려받는 서명 GET URL(원본 다운로드, 5차 QA 24번). 5분이면 큰 파일을 이어 받거나
 * 주소를 다시 열 때 만료되므로 1시간으로 둔다. 미리보기·업로드·작업 전달은 SIGNED_URL_TTL_SECONDS 그대로다
 */
export const DOWNLOAD_URL_TTL_SECONDS = 3600;
// docs/api.md complete: HEAD 5초, 복사 30초
const HEAD_TIMEOUT_MS = 5_000;
const COPY_TIMEOUT_MS = 30_000;
const DELETE_TIMEOUT_MS = 5_000;
const LIST_TIMEOUT_MS = 10_000;
// 사양서 읽기(F1-04). 20MiB 이하만 받으므로 30초면 충분하다
const READ_TIMEOUT_MS = 30_000;
// 서버가 만든 작은 파일 쓰기(시연 모델 미리보기 GLB 등)
const WRITE_TIMEOUT_MS = 30_000;

/** Stop before reading a known oversized body, or as soon as streaming exceeds the cap. */
export async function readBoundedObject(
  body: Readable,
  maxBytes: number,
  contentLength?: number,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    if (contentLength !== undefined && contentLength > maxBytes)
      throw new Error('OBJECT_TOO_LARGE');
    for await (const chunk of body as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > maxBytes) throw new Error('OBJECT_TOO_LARGE');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, size);
  } finally {
    body.destroy();
  }
}

/** 매번 새 임의 키. 경로에 내부 id를 넣지 않는다 (docs/erd.md 3.2) */
export function newObjectKey(
  prefix: 'uploads' | 'files',
  format: FileFormat,
): string {
  return `${prefix}/${randomBytes(16).toString('hex')}.${format.toLowerCase()}`;
}

// 글자 방향을 바꾸는 문자: 저장 창에 보이는 확장자를 속일 수 있다 (예: "abc[RLO]gpj.exe")
const BIDI_CONTROLS = /[\u202A-\u202E\u2066-\u2069]/g;

/** 원본 이름으로 내려받게 한다. 옛 브라우저용 filename은 ASCII만, 실제 이름은 filename*(RFC 5987) */
export function attachmentDisposition(fileName: string): string {
  // 짝 없는 서로게이트는 encodeURIComponent가 URIError를 던진다
  const name = fileName
    .replaceAll(BIDI_CONTROLS, '')
    .replaceAll(/\p{Cs}/gu, '\uFFFD');
  const ascii = name.replaceAll(/[^\x20-\x7e]|["\\]/g, '_');
  const encoded = encodeURIComponent(name).replaceAll(
    /['()*]/g,
    (c) => `%${(c.codePointAt(0) ?? 0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** 시간 초과·연결 실패·저장소 5xx·429, 또는 저장소 설정 없음. 부른 쪽은 롤백하고 다시 시도하게 한다 */
export class StorageUnavailableError extends ApiError {
  override readonly retryAfterSeconds = 5;

  constructor() {
    super(
      HttpStatus.SERVICE_UNAVAILABLE,
      'STORAGE_UNAVAILABLE',
      '파일 저장소에 잠시 연결할 수 없습니다. 잠시 뒤 다시 시도해주세요',
    );
  }
}

/**
 * S3 호환 파일 저장소 (docs/erd.md 1.4·3.2·3.3). 테스트는 이 클래스를 가짜로 바꿀 수 있다.
 * 장애는 StorageUnavailableError(503)로, 권한·설정 오류(403 등)는 원래 오류(500)로 던진다
 */
export abstract class ObjectStorage {
  abstract readonly configured: boolean;
  /** 형식·크기를 서명에 고정한 5분짜리 PUT URL */
  abstract presignPut(
    key: string,
    object: { contentType: string; sizeBytes: number },
  ): Promise<string>;
  /**
   * GET URL(기본 5분, expiresInSeconds로 바꿀 수 있다). 응답은 지정한 Content-Type + attachment. 키가 있는지는 확인하지 않는다
   */
  abstract presignGet(
    key: string,
    object: {
      contentType: string;
      fileName: string;
      expiresInSeconds?: number;
    },
  ): Promise<string>;
  /** 없으면 null */
  abstract head(
    key: string,
  ): Promise<{ sizeBytes: number; contentType: string | null } | null>;
  /** 서버 측 복사. 원본이 없으면 false */
  abstract copy(from: string, to: string): Promise<boolean>;
  /**
   * 내용 전체를 메모리로 읽는다(서버가 직접 처리하는 작은 파일만, 예: 사양서).
   * 없으면 null, maxBytes보다 크면 OBJECT_TOO_LARGE를 던진다
   */
  abstract read(key: string, maxBytes: number): Promise<Buffer | null>;
  /** 서버가 만든 내용을 그대로 쓴다(덮어씀). 메모리에 든 작은 파일만 */
  abstract write(key: string, body: Buffer, contentType: string): Promise<void>;
  /** 없는 키도 성공 */
  abstract delete(key: string): Promise<void>;
  /** 접두어 아래 객체 한 쪽(최대 1000개, 키 순). `next`를 다시 넘기면 다음 쪽, 마지막 쪽이면 null */
  abstract list(prefix: string, next: string | null): Promise<ObjectPage>;
  /** 헬스체크용. 오류를 바꾸지 않고 그대로 던진다 */
  abstract ping(timeoutMs: number): Promise<void>;
}

export type ObjectPage = {
  objects: { key: string; modifiedAt: Date }[];
  next: string | null;
};

type Connection = {
  client: S3Client;
  signer: S3Client;
  bucket: string;
  signerBucket: string;
};

function sdkMetadata(error: unknown): { httpStatusCode?: number } | undefined {
  return (error as { $metadata?: { httpStatusCode?: number } } | null)
    ?.$metadata;
}

function httpStatus(error: unknown): number | undefined {
  return sdkMetadata(error)?.httpStatusCode;
}

/**
 * 보냈는데 응답을 못 받음(연결 실패·시간 초과), 5xx, 429.
 * $metadata가 없으면 보내기 전의 설정 오류(주소·리전 형식 등), 다른 4xx는 권한·설정 문제라 다시 해도 같다
 */
function isUnavailable(error: unknown): boolean {
  if (!sdkMetadata(error)) return false;
  const status = httpStatus(error);
  return status === undefined || status === 429 || status >= 500;
}

/** 로그용 요약: 이름·HTTP 상태·메시지만. SDK 오류의 다른 속성(서명 문자열 등)은 넣지 않는다 */
export function describeStorageError(error: unknown): string {
  const { name, message } = error as Error;
  return `${name} ${httpStatus(error) ?? 'HTTP 상태 없음'} ${message}`;
}

// NoSuchBucket도 404지만 설정 오류라 "객체 없음"으로 보지 않는다.
// HEAD는 본문이 없어 버킷이 없어도 NotFound로 온다 → 이 경우는 헬스체크(HeadBucket)가 잡는다
function isMissing(error: unknown): boolean {
  return httpStatus(error) === 404 && (error as Error).name !== 'NoSuchBucket';
}

@Injectable()
export class S3ObjectStorage extends ObjectStorage {
  private readonly logger = new Logger(S3ObjectStorage.name);
  private readonly s3: Connection | null;
  readonly configured: boolean;

  constructor(config: ConfigService<Env, true>) {
    super();
    const endpoint = config.get('STORAGE_ENDPOINT', { infer: true });
    const bucket = config.get('STORAGE_BUCKET', { infer: true });
    const accessKeyId = config.get('STORAGE_ACCESS_KEY', { infer: true });
    const secretAccessKey = config.get('STORAGE_SECRET_KEY', { infer: true });
    // env 검증이 넷을 함께 요구하므로 하나라도 없으면 전부 없음
    if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
      this.logger.warn(
        'STORAGE_* 설정이 없어 파일 저장소를 쓰는 요청은 503으로 응답함',
      );
      this.s3 = null;
      this.configured = false;
      return;
    }
    const options = {
      region: config.get('STORAGE_REGION', { infer: true }),
      credentials: { accessKeyId, secretAccessKey },
      // MinIO·KakaoCloud는 버킷 이름을 경로에 넣는 방식
      forcePathStyle: true,
      // 재시도하면 HEAD 5초·복사 30초 제한을 넘는다. 다시 시도는 클라이언트가 Retry-After 뒤에
      maxAttempts: 1,
      // 기본값(WHEN_SUPPORTED)이면 서명 PUT에 빈 본문의 체크섬이 붙어 브라우저 업로드가 실패한다
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    } as const;
    const client = new S3Client({ ...options, endpoint });
    const publicEndpoint = config.get('STORAGE_PUBLIC_ENDPOINT', {
      infer: true,
    });
    this.s3 = {
      client,
      // 서명에 Host가 들어가므로 브라우저가 접속할 주소로 서명한다
      signer: publicEndpoint
        ? new S3Client({ ...options, endpoint: publicEndpoint })
        : client,
      bucket,
      // 서명 URL만 `<프로젝트ID>:<버킷>`을 쓸 수 있다. 서버 요청은 STORAGE_BUCKET (env.ts).
      // ConfigService는 검증에서 뺀 빈 값(KEY=)을 process.env에서 다시 돌려주므로 ??가 아닌 ||
      signerBucket:
        config.get('STORAGE_SIGNATURE_BUCKET', { infer: true }) || bucket,
    };
    this.configured = true;
  }

  async presignPut(
    key: string,
    object: { contentType: string; sizeBytes: number },
  ): Promise<string> {
    const { signer, signerBucket } = this.connection();
    return getSignedUrl(
      signer,
      new PutObjectCommand({
        Bucket: signerBucket,
        Key: key,
        ContentType: object.contentType,
        ContentLength: object.sizeBytes,
      }),
      {
        expiresIn: SIGNED_URL_TTL_SECONDS,
        // presigner는 기본으로 content-type을 서명에서 뺀다 → 둘 다 명시해 다른 형식·크기의 PUT을 거절시킨다
        signableHeaders: new Set(['content-type', 'content-length']),
      },
    );
  }

  async presignGet(
    key: string,
    object: {
      contentType: string;
      fileName: string;
      /** 서명 유효 시간(초). 없으면 SIGNED_URL_TTL_SECONDS(5분) */
      expiresInSeconds?: number;
    },
  ): Promise<string> {
    const { signer, signerBucket } = this.connection();
    return getSignedUrl(
      signer,
      new GetObjectCommand({
        Bucket: signerBucket,
        Key: key,
        ResponseContentType: object.contentType,
        ResponseContentDisposition: attachmentDisposition(object.fileName),
      }),
      { expiresIn: object.expiresInSeconds ?? SIGNED_URL_TTL_SECONDS },
    );
  }

  async head(
    key: string,
  ): Promise<{ sizeBytes: number; contentType: string | null } | null> {
    try {
      const out = await this.run('HEAD', HEAD_TIMEOUT_MS, (s3, abortSignal) =>
        s3.client.send(new HeadObjectCommand({ Bucket: s3.bucket, Key: key }), {
          abortSignal,
        }),
      );
      // 크기 없는 HEAD 응답(프록시가 헤더를 떼는 등)을 0으로 기록하면 워커가 매번 크기 불일치로 실패한다 → 저장소 문제로 본다
      if (out.ContentLength === undefined) throw new StorageUnavailableError();
      return {
        sizeBytes: out.ContentLength,
        contentType: out.ContentType ?? null,
      };
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async copy(from: string, to: string): Promise<boolean> {
    try {
      await this.run('COPY', COPY_TIMEOUT_MS, (s3, abortSignal) =>
        s3.client.send(
          new CopyObjectCommand({
            Bucket: s3.bucket,
            Key: to,
            CopySource: [s3.bucket, ...from.split('/')]
              .map(encodeURIComponent)
              .join('/'),
          }),
          { abortSignal },
        ),
      );
      return true;
    } catch (error) {
      if (isMissing(error)) return false;
      throw error;
    }
  }

  async read(key: string, maxBytes: number): Promise<Buffer | null> {
    try {
      return await this.run('GET', READ_TIMEOUT_MS, async (s3, abortSignal) => {
        const out = await s3.client.send(
          new GetObjectCommand({ Bucket: s3.bucket, Key: key }),
          { abortSignal },
        );
        // 크기를 먼저 보고 큰 파일은 본문을 읽지 않는다
        const body = out.Body;
        if (!body) throw new Error('OBJECT_TOO_LARGE');
        if (!(body instanceof Readable))
          throw new Error('OBJECT_BODY_UNSUPPORTED');
        return readBoundedObject(body, maxBytes, out.ContentLength);
      });
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async write(key: string, body: Buffer, contentType: string): Promise<void> {
    await this.run('PUT', WRITE_TIMEOUT_MS, (s3, abortSignal) =>
      s3.client.send(
        new PutObjectCommand({
          Bucket: s3.bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          ContentLength: body.length,
        }),
        { abortSignal },
      ),
    );
  }

  async delete(key: string): Promise<void> {
    await this.run('DELETE', DELETE_TIMEOUT_MS, (s3, abortSignal) =>
      s3.client.send(new DeleteObjectCommand({ Bucket: s3.bucket, Key: key }), {
        abortSignal,
      }),
    );
  }

  async list(prefix: string, next: string | null): Promise<ObjectPage> {
    const out = await this.run('LIST', LIST_TIMEOUT_MS, (s3, abortSignal) =>
      s3.client.send(
        new ListObjectsV2Command({
          Bucket: s3.bucket,
          Prefix: prefix,
          ContinuationToken: next ?? undefined,
        }),
        { abortSignal },
      ),
    );
    return {
      objects: (out.Contents ?? []).flatMap(({ Key, LastModified }) =>
        Key && LastModified ? [{ key: Key, modifiedAt: LastModified }] : [],
      ),
      next: (out.IsTruncated && out.NextContinuationToken) || null,
    };
  }

  async ping(timeoutMs: number): Promise<void> {
    const { client, bucket } = this.connection();
    await client.send(new HeadBucketCommand({ Bucket: bucket }), {
      abortSignal: AbortSignal.timeout(timeoutMs),
    });
  }

  private connection(): Connection {
    if (!this.s3) throw new StorageUnavailableError();
    return this.s3;
  }

  /** 시간 제한을 걸고, 장애는 StorageUnavailableError로 바꾼다. 서명 URL은 로그에 남기지 않는다 */
  private async run<T>(
    op: string,
    timeoutMs: number,
    send: (s3: Connection, abortSignal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const s3 = this.connection();
    try {
      return await send(s3, AbortSignal.timeout(timeoutMs));
    } catch (error) {
      if (!isUnavailable(error)) throw error;
      this.logger.warn(
        `저장소 ${op} 실패 → 503: ${describeStorageError(error)}`,
      );
      throw new StorageUnavailableError();
    }
  }
}
