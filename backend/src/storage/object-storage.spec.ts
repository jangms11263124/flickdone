import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { Logger, type ArgumentsHost } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { ApiExceptionFilter } from '../common/api-exception.filter';
import { validateEnv, type Env } from '../config/env';
import {
  attachmentDisposition,
  DOWNLOAD_URL_TTL_SECONDS,
  newObjectKey,
  readBoundedObject,
  S3ObjectStorage,
  StorageUnavailableError,
} from './object-storage';

const BUCKET = 'test-bucket';

function storageAt(
  endpoint?: string,
  publicEndpoint?: string,
  signatureBucket?: string,
): S3ObjectStorage {
  const env: Partial<Env> = endpoint
    ? {
        STORAGE_ENDPOINT: endpoint,
        STORAGE_REGION: 'us-east-1',
        STORAGE_BUCKET: BUCKET,
        STORAGE_ACCESS_KEY: 'test-access',
        STORAGE_SECRET_KEY: 'test-secret',
        ...(publicEndpoint && { STORAGE_PUBLIC_ENDPOINT: publicEndpoint }),
        ...(signatureBucket && { STORAGE_SIGNATURE_BUCKET: signatureBucket }),
      }
    : { STORAGE_REGION: 'us-east-1' };
  // ConfigService는 없는 키를 process.env에서 찾으므로, 셸의 STORAGE_*가 섞이지 않게 가짜를 쓴다
  const config = { get: (key: keyof Env) => env[key] };
  return new S3ObjectStorage(config as unknown as ConfigService<Env, true>);
}

/** 정해진 상태·본문으로 답하는 가짜 S3. 받은 요청을 모은다 */
async function fakeS3(
  status: number,
  body = '',
  headers: Record<string, string> = {},
): Promise<{ url: string; requests: IncomingMessage[]; server: Server }> {
  const requests: IncomingMessage[] = [];
  const server = createServer((req, res) => {
    requests.push(req);
    res.writeHead(status, headers).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, requests, server };
}

const s3Error = (code: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>x</Message></Error>`;

describe('ObjectStorage 도우미', () => {
  it('크기 초과가 알려진 본문은 읽지 않고 닫는다', async () => {
    const read = jest.fn();
    const body = new Readable({ read });
    await expect(readBoundedObject(body, 20, 60)).rejects.toThrow(
      'OBJECT_TOO_LARGE',
    );
    expect(read).not.toHaveBeenCalled();
    expect(body.destroyed).toBe(true);
  });

  it.each([undefined, 1])(
    '크기 정보가 %s여도 스트리밍 상한에서 중단한다',
    async (length) => {
      let chunks = 0;
      const body = Readable.from(
        (function* () {
          for (let i = 0; i < 100; i++) {
            chunks++;
            yield Buffer.alloc(10);
          }
        })(),
        { highWaterMark: 1 },
      );
      await expect(readBoundedObject(body, 20, length)).rejects.toThrow(
        'OBJECT_TOO_LARGE',
      );
      expect(chunks).toBeLessThan(100);
      expect(body.destroyed).toBe(true);
    },
  );

  it('상한과 같은 본문은 원문 그대로 반환한다', async () => {
    const body = Readable.from([Buffer.from('ab'), Buffer.from('cd')]);
    await expect(readBoundedObject(body, 4, 4)).resolves.toEqual(
      Buffer.from('abcd'),
    );
  });
  it('키는 접두어/32자리 임의 값.확장자이고 매번 다르다', () => {
    const a = newObjectKey('uploads', 'STL');
    expect(a).toMatch(/^uploads\/[0-9a-f]{32}\.stl$/);
    expect(newObjectKey('files', 'JPG')).toMatch(/^files\/[0-9a-f]{32}\.jpg$/);
    expect(newObjectKey('uploads', 'STL')).not.toBe(a);
  });

  it('다운로드 이름: ASCII 대체 이름 + UTF-8 실제 이름, 따옴표·줄바꿈은 헤더를 깨지 못한다', () => {
    expect(attachmentDisposition('견적 "A".pdf')).toBe(
      `attachment; filename="__ _A_.pdf"; filename*=UTF-8''%EA%B2%AC%EC%A0%81%20%22A%22.pdf`,
    );
    expect(attachmentDisposition("it's (1)*.stl")).toBe(
      `attachment; filename="it's (1)*.stl"; filename*=UTF-8''it%27s%20%281%29%2A.stl`,
    );
    expect(attachmentDisposition('a\r\nb.pdf')).toBe(
      `attachment; filename="a__b.pdf"; filename*=UTF-8''a%0D%0Ab.pdf`,
    );
    // 글자 방향 제어 문자는 뺀다: 저장 창에 "a[RLO]gpj.stl"이 "alts.jpg"처럼 보이지 않게
    expect(attachmentDisposition('a\u202Egpj\u2066.stl\u2069')).toBe(
      `attachment; filename="agpj.stl"; filename*=UTF-8''agpj.stl`,
    );
    // 짝 없는 서로게이트는 U+FFFD로 (encodeURIComponent의 URIError 방지)
    expect(attachmentDisposition('\uD800.stl')).toBe(
      `attachment; filename="_.stl"; filename*=UTF-8''%EF%BF%BD.stl`,
    );
  });

  it('Retry-After: 503 STORAGE_UNAVAILABLE 응답에 5초를 붙인다', () => {
    const res = {
      setHeader: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const host = {
      switchToHttp: () => ({ getResponse: () => res }),
    } as unknown as ArgumentsHost;
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    new ApiExceptionFilter().catch(new StorageUnavailableError(), host);
    log.mockRestore();
    expect(res.setHeader).toHaveBeenCalledWith('Retry-After', '5');
    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith({
      error: expect.objectContaining({
        code: 'STORAGE_UNAVAILABLE',
      }) as unknown,
    });
  });
});

describe('S3ObjectStorage 설정 없음', () => {
  it('앱은 뜨고 모든 호출이 503 STORAGE_UNAVAILABLE', async () => {
    const storage = storageAt();
    expect(storage.configured).toBe(false);
    const calls = [
      storage.presignPut('uploads/a.stl', {
        contentType: 'model/stl',
        sizeBytes: 1,
      }),
      storage.presignGet('files/a.stl', {
        contentType: 'model/stl',
        fileName: 'a.stl',
      }),
      storage.head('files/a.stl'),
      storage.copy('uploads/a.stl', 'files/a.stl'),
      storage.delete('files/a.stl'),
      storage.ping(100),
    ];
    for (const call of calls)
      await expect(call).rejects.toBeInstanceOf(StorageUnavailableError);
  });
});

describe('S3ObjectStorage 서명 URL', () => {
  // 서버가 붙는 내부 주소와 브라우저용 공개 주소가 다른 경우
  const storage = storageAt('https://minio:9000', 'http://localhost:9000');

  it('PUT: 공개 주소로 5분, Content-Type·크기를 서명에 넣고 체크섬은 붙이지 않는다', async () => {
    const url = new URL(
      await storage.presignPut('uploads/a.stl', {
        contentType: 'model/stl',
        sizeBytes: 1234,
      }),
    );
    expect(url.origin).toBe('http://localhost:9000');
    expect(url.pathname).toBe(`/${BUCKET}/uploads/a.stl`);
    expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe(
      'content-length;content-type;host',
    );
    expect(url.search).not.toMatch(/checksum/i);
  });

  it('GET: 공개 주소로 5분, 응답 Content-Type과 attachment 지정', async () => {
    const url = new URL(
      await storage.presignGet('files/a.pdf', {
        contentType: 'application/pdf',
        fileName: '사양서.pdf',
      }),
    );
    expect(url.origin).toBe('http://localhost:9000');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
    expect(url.searchParams.get('response-content-type')).toBe(
      'application/pdf',
    );
    expect(url.searchParams.get('response-content-disposition')).toBe(
      attachmentDisposition('사양서.pdf'),
    );
  });

  it('GET: 유효 시간을 주면 그 초만큼 서명한다(원본 내려받기 1시간)', async () => {
    const url = new URL(
      await storage.presignGet('files/a.stl', {
        contentType: 'model/stl',
        fileName: 'a.stl',
        expiresInSeconds: DOWNLOAD_URL_TTL_SECONDS,
      }),
    );
    expect(url.searchParams.get('X-Amz-Expires')).toBe('3600');
  });

  it('공개 주소·서명 버킷이 없으면 STORAGE_ENDPOINT·STORAGE_BUCKET으로 서명한다', async () => {
    const storage = storageAt('http://127.0.0.1:9000');
    const put = new URL(
      await storage.presignPut('uploads/a.stl', {
        contentType: 'model/stl',
        sizeBytes: 1,
      }),
    );
    const get = new URL(
      await storage.presignGet('files/a.pdf', {
        contentType: 'application/pdf',
        fileName: 'a.pdf',
      }),
    );
    expect(put.origin).toBe('http://127.0.0.1:9000');
    expect(put.pathname).toBe(`/${BUCKET}/uploads/a.stl`);
    expect(get.pathname).toBe(`/${BUCKET}/files/a.pdf`);
  });

  it('실제 ConfigService: 서명 버킷이 빈 값(KEY=)이면 STORAGE_BUCKET으로 서명한다', async () => {
    // 검증은 빈 값을 빼지만 ConfigService.get은 process.env의 ''를 다시 돌려준다
    const env = jest.replaceProperty(process, 'env', {
      DATABASE_URL: 'postgres://user:pass@localhost:5432/orinu',
      JWT_SECRET: 'x'.repeat(32),
      STORAGE_ENDPOINT: 'http://127.0.0.1:9000',
      STORAGE_BUCKET: BUCKET,
      STORAGE_ACCESS_KEY: 'test-access',
      STORAGE_SECRET_KEY: 'test-secret',
      STORAGE_SIGNATURE_BUCKET: '',
    });
    try {
      const app = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({ ignoreEnvFile: true, validate: validateEnv }),
        ],
      }).compile();
      const config = app.get<ConfigService<Env, true>>(ConfigService);
      expect(config.get('STORAGE_SIGNATURE_BUCKET', { infer: true })).toBe('');
      const url = new URL(
        await new S3ObjectStorage(config).presignPut('uploads/a.stl', {
          contentType: 'model/stl',
          sizeBytes: 1,
        }),
      );
      expect(url.pathname).toBe(`/${BUCKET}/uploads/a.stl`);
    } finally {
      env.restore();
    }
  });
});

describe('S3ObjectStorage 서명 버킷 분리', () => {
  const SIGNATURE_BUCKET = `project-1:${BUCKET}`;
  let fake: Awaited<ReturnType<typeof fakeS3>>;
  let storage: S3ObjectStorage;
  beforeEach(async () => {
    // HEAD 응답에도 크기가 있어야 한다 (없으면 저장소 문제로 503)
    const body = '<CopyObjectResult><ETag>"x"</ETag></CopyObjectResult>';
    fake = await fakeS3(200, body, { 'content-length': String(body.length) });
    storage = storageAt(fake.url, undefined, SIGNATURE_BUCKET);
  });
  afterEach(() => new Promise((resolve) => fake.server.close(resolve)));

  it('서명 PUT·GET URL만 서명 버킷을 쓴다', async () => {
    const put = new URL(
      await storage.presignPut('uploads/a.stl', {
        contentType: 'model/stl',
        sizeBytes: 1,
      }),
    );
    const get = new URL(
      await storage.presignGet('files/a.pdf', {
        contentType: 'application/pdf',
        fileName: 'a.pdf',
      }),
    );
    expect(decodeURIComponent(put.pathname)).toBe(
      `/${SIGNATURE_BUCKET}/uploads/a.stl`,
    );
    expect(decodeURIComponent(get.pathname)).toBe(
      `/${SIGNATURE_BUCKET}/files/a.pdf`,
    );
  });

  it('조회·복사·읽기·삭제·헬스체크는 STORAGE_BUCKET 그대로', async () => {
    await storage.head('uploads/a.stl');
    await storage.copy('uploads/a.stl', 'files/b.stl');
    await storage.read('files/b.stl', 1_000);
    await storage.delete('files/b.stl');
    await storage.ping(1_000);
    expect(fake.requests.map((r) => r.url?.split('?')[0])).toEqual([
      `/${BUCKET}/uploads/a.stl`,
      `/${BUCKET}/files/b.stl`,
      `/${BUCKET}/files/b.stl`,
      `/${BUCKET}/files/b.stl`,
      `/${BUCKET}/`,
    ]);
    expect(fake.requests[1]?.headers['x-amz-copy-source']).toBe(
      `${BUCKET}/uploads/a.stl`,
    );
  });
});

describe('S3ObjectStorage 저장소 응답 처리', () => {
  const servers: Server[] = [];
  async function serve(...args: Parameters<typeof fakeS3>) {
    const fake = await fakeS3(...args);
    servers.push(fake.server);
    return { ...fake, storage: storageAt(fake.url) };
  }
  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map((s) => new Promise((resolve) => s.close(resolve))),
    );
  });

  it('GET 스트림은 상한 이하만 읽고 큰 파일은 거절한다', async () => {
    const { storage } = await serve(200, 'abcdef');
    await expect(storage.read('spec/a.pdf', 6)).resolves.toEqual(
      Buffer.from('abcdef'),
    );
    await expect(storage.read('spec/a.pdf', 5)).rejects.toThrow(
      'OBJECT_TOO_LARGE',
    );
  });

  it('HEAD: 있으면 크기·Content-Type', async () => {
    const { storage } = await serve(200, '', {
      'content-length': '123',
      'content-type': 'model/stl',
    });
    await expect(storage.head('uploads/a.stl')).resolves.toEqual({
      sizeBytes: 123,
      contentType: 'model/stl',
    });
  });

  it('HEAD: 없으면 null', async () => {
    const { storage } = await serve(404);
    await expect(storage.head('uploads/a.stl')).resolves.toBeNull();
  });

  it('HEAD: 크기(Content-Length)가 없으면 0이 아니라 저장소 문제 503', async () => {
    const { storage } = await serve(200, '', { 'content-type': 'model/stl' });
    await expect(storage.head('uploads/a.stl')).rejects.toBeInstanceOf(
      StorageUnavailableError,
    );
  });

  it('5xx는 재시도 없이 한 번만 부르고 503', async () => {
    const { storage, requests } = await serve(500, s3Error('InternalError'));
    await expect(storage.head('uploads/a.stl')).rejects.toBeInstanceOf(
      StorageUnavailableError,
    );
    expect(requests).toHaveLength(1);
  });

  it('403 등 권한·설정 오류는 503이 아닌 원래 오류(→ 500)', async () => {
    const { storage } = await serve(403, s3Error('AccessDenied'));
    const error: unknown = await storage
      .delete('files/a.stl')
      .catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(StorageUnavailableError);
    expect(error).toMatchObject({ $metadata: { httpStatusCode: 403 } });
  });

  it('429(요청 과다)도 잠시 뒤 다시 할 일이라 503', async () => {
    const { storage } = await serve(429, s3Error('SlowDown'));
    await expect(storage.head('uploads/a.stl')).rejects.toBeInstanceOf(
      StorageUnavailableError,
    );
  });

  it('보내기 전에 난 설정 오류(주소 형식)는 503이 아닌 원래 오류', async () => {
    const error: unknown = await storageAt('localhost:9000')
      .head('uploads/a.stl')
      .catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(StorageUnavailableError);
    expect(error).toMatchObject({ name: 'EndpointError' });
  });

  it('연결 실패는 503', async () => {
    await expect(
      storageAt('http://127.0.0.1:1').head('uploads/a.stl'),
    ).rejects.toBeInstanceOf(StorageUnavailableError);
  });

  it('HEAD가 5초 안에 답하지 않으면 503', async () => {
    const server = createServer(() => undefined); // 요청을 받고 답하지 않음
    servers.push(server);
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const { port } = server.address() as AddressInfo;
    const started = Date.now();
    await expect(
      storageAt(`http://127.0.0.1:${port}`).head('uploads/a.stl'),
    ).rejects.toBeInstanceOf(StorageUnavailableError);
    expect(Date.now() - started).toBeGreaterThanOrEqual(4_900);
    server.closeAllConnections();
  }, 10_000);

  it('복사: 성공하면 true, 원본 경로를 인코딩해 보낸다', async () => {
    const { storage, requests } = await serve(
      200,
      '<CopyObjectResult><ETag>"x"</ETag></CopyObjectResult>',
    );
    await expect(storage.copy('uploads/a b.stl', 'files/c.stl')).resolves.toBe(
      true,
    );
    expect(requests[0]?.url).toBe(`/${BUCKET}/files/c.stl?x-id=CopyObject`);
    expect(requests[0]?.headers['x-amz-copy-source']).toBe(
      `${BUCKET}/uploads/a%20b.stl`,
    );
  });

  it('복사: 원본이 없으면 false, 버킷이 없으면 설정 오류로 던진다', async () => {
    const missing = await serve(404, s3Error('NoSuchKey'));
    await expect(
      missing.storage.copy('uploads/a.stl', 'files/b.stl'),
    ).resolves.toBe(false);
    const noBucket = await serve(404, s3Error('NoSuchBucket'));
    const error: unknown = await noBucket.storage
      .copy('uploads/a.stl', 'files/b.stl')
      .catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(StorageUnavailableError);
    expect(error).toMatchObject({ name: 'NoSuchBucket' });
  });

  it('복사: 200인데 본문이 오류면(S3 복사 도중 실패) 503', async () => {
    const { storage } = await serve(200, s3Error('InternalError'));
    await expect(
      storage.copy('uploads/a.stl', 'files/b.stl'),
    ).rejects.toBeInstanceOf(StorageUnavailableError);
  });

  it('복사·삭제도 5xx면 503', async () => {
    const { storage } = await serve(503, s3Error('SlowDown'));
    await expect(
      storage.copy('uploads/a.stl', 'files/b.stl'),
    ).rejects.toBeInstanceOf(StorageUnavailableError);
    await expect(storage.delete('files/b.stl')).rejects.toBeInstanceOf(
      StorageUnavailableError,
    );
  });

  it('삭제: 성공(204)', async () => {
    const { storage } = await serve(204);
    await expect(storage.delete('files/a.stl')).resolves.toBeUndefined();
  });

  it('목록: 접두어·이어 받기 토큰을 보내고, 잘린 쪽에서만 다음 토큰을 준다', async () => {
    const page = (truncated: boolean) =>
      `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>${BUCKET}</Name><Prefix>files/</Prefix>` +
      `<KeyCount>1</KeyCount><MaxKeys>1000</MaxKeys><IsTruncated>${truncated}</IsTruncated>` +
      (truncated
        ? '<NextContinuationToken>tok-2</NextContinuationToken>'
        : '') +
      '<Contents><Key>files/a.stl</Key><LastModified>2026-11-01T00:00:00.000Z</LastModified><Size>3</Size></Contents>' +
      '</ListBucketResult>';
    const first = await serve(200, page(true));
    await expect(first.storage.list('files/', null)).resolves.toEqual({
      objects: [
        { key: 'files/a.stl', modifiedAt: new Date('2026-11-01T00:00:00Z') },
      ],
      next: 'tok-2',
    });
    const query = (url = '') => new URL(url, 'https://x').searchParams;
    expect(query(first.requests[0]?.url).get('list-type')).toBe('2');
    expect(query(first.requests[0]?.url).get('prefix')).toBe('files/');
    expect(query(first.requests[0]?.url).has('continuation-token')).toBe(false);

    const last = await serve(200, page(false));
    await expect(last.storage.list('files/', 'tok-2')).resolves.toMatchObject({
      next: null,
    });
    expect(query(last.requests[0]?.url).get('continuation-token')).toBe(
      'tok-2',
    );
  });

  it('목록도 5xx면 503', async () => {
    const { storage } = await serve(503, s3Error('SlowDown'));
    await expect(storage.list('files/', null)).rejects.toBeInstanceOf(
      StorageUnavailableError,
    );
  });
});
