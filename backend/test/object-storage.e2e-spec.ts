import { ConfigService } from '@nestjs/config';
import { validateEnv, type Env } from '../src/config/env';
import {
  CONTENT_TYPES,
  newObjectKey,
  S3ObjectStorage,
  StorageUnavailableError,
} from '../src/storage/object-storage';

/**
 * 실제 S3 호환 저장소가 필요하다 (로컬 MinIO 등, 버킷은 미리 만들어 둠).
 * STORAGE_ENDPOINT가 없으면 건너뛴다. 서명 검증(형식·크기·만료)은 저장소가 하므로 가짜 서버로는 확인할 수 없다
 */
const describeIfStorage = process.env.STORAGE_ENDPOINT
  ? describe
  : describe.skip;

/** 403이고, 거절 이유(S3 오류 본문)가 기대한 것인지 본다 */
async function expectDenied(response: Promise<Response>, reason: RegExp) {
  const res = await response;
  expect(res.status).toBe(403);
  expect(await res.text()).toMatch(reason);
}

describeIfStorage('ObjectStorage (실제 저장소, e2e)', () => {
  const env = validateEnv(process.env);
  const storage = new S3ObjectStorage(new ConfigService<Env, true>(env));
  const body = Buffer.from('solid test\nendsolid test\n');
  const created: string[] = [];

  function put(url: string, contentType: string, data: Buffer = body) {
    return fetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': contentType },
      body: new Uint8Array(data),
    });
  }

  async function uploaded(): Promise<string> {
    const key = newObjectKey('uploads', 'STL');
    created.push(key);
    const url = await storage.presignPut(key, {
      contentType: CONTENT_TYPES.STL,
      sizeBytes: body.length,
    });
    expect((await put(url, CONTENT_TYPES.STL)).status).toBe(200);
    return key;
  }

  afterAll(async () => {
    await Promise.all(created.map((key) => storage.delete(key)));
  });

  it('설정이 있으면 configured이고 버킷에 닿는다', async () => {
    expect(storage.configured).toBe(true);
    await expect(storage.ping(2000)).resolves.toBeUndefined();
  });

  it('서명 PUT: 같은 형식·크기면 올라가고 HEAD로 크기·형식을 본다', async () => {
    const key = await uploaded();
    await expect(storage.head(key)).resolves.toEqual({
      sizeBytes: body.length,
      contentType: CONTENT_TYPES.STL,
    });
  });

  it('서명 PUT: 다른 Content-Type이나 다른 크기는 저장소가 거절한다', async () => {
    const key = newObjectKey('uploads', 'STL');
    created.push(key);
    const url = await storage.presignPut(key, {
      contentType: CONTENT_TYPES.STL,
      sizeBytes: body.length,
    });
    await expectDenied(put(url, 'text/html'), /SignatureDoesNotMatch/);
    await expectDenied(
      put(url, CONTENT_TYPES.STL, Buffer.concat([body, body])),
      /SignatureDoesNotMatch/,
    );
    await expect(storage.head(key)).resolves.toBeNull();
  });

  it('서명 PUT: 5분이 지나면 거절한다', async () => {
    const key = newObjectKey('uploads', 'STL');
    created.push(key);
    // 6분 전 시각으로 서명한다 (서명 시각은 Date에서 읽음)
    jest.useFakeTimers({ now: Date.now() - 6 * 60_000 });
    let url: string;
    try {
      url = await storage.presignPut(key, {
        contentType: CONTENT_TYPES.STL,
        sizeBytes: body.length,
      });
    } finally {
      jest.useRealTimers();
    }
    await expectDenied(put(url, CONTENT_TYPES.STL), /expired/i);
  });

  it('복사: 같은 크기의 불변 객체가 생기고, 원본이 없으면 false', async () => {
    const from = await uploaded();
    const to = newObjectKey('files', 'STL');
    created.push(to);
    await expect(storage.copy(from, to)).resolves.toBe(true);
    await expect(storage.head(to)).resolves.toEqual({
      sizeBytes: body.length,
      contentType: CONTENT_TYPES.STL,
    });
    await expect(
      storage.copy(
        newObjectKey('uploads', 'STL'),
        newObjectKey('files', 'STL'),
      ),
    ).resolves.toBe(false);
  });

  it('서명 GET: 형식별 Content-Type + attachment(원본 이름)로 받는다, 없는 키는 404', async () => {
    const key = await uploaded();
    const res = await fetch(
      await storage.presignGet(key, {
        contentType: CONTENT_TYPES.STL,
        fileName: '브래킷 v2.stl',
      }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe(CONTENT_TYPES.STL);
    expect(res.headers.get('content-disposition')).toBe(
      `attachment; filename="___ v2.stl"; filename*=UTF-8''%EB%B8%8C%EB%9E%98%ED%82%B7%20v2.stl`,
    );
    expect(Buffer.from(await res.arrayBuffer())).toEqual(body);

    const missing = await fetch(
      await storage.presignGet(newObjectKey('files', 'STL'), {
        contentType: CONTENT_TYPES.STL,
        fileName: 'a.stl',
      }),
    );
    expect(missing.status).toBe(404);
  });

  it('삭제: 있는 키·없는 키 모두 성공', async () => {
    const key = await uploaded();
    await expect(storage.delete(key)).resolves.toBeUndefined();
    await expect(storage.head(key)).resolves.toBeNull();
    await expect(storage.delete(key)).resolves.toBeUndefined();
  });

  it('비밀 키가 틀리면 503이 아닌 원래 오류(403 → 500 응답)', async () => {
    const wrong = new S3ObjectStorage(
      new ConfigService<Env, true>({
        ...env,
        STORAGE_SECRET_KEY: `${env.STORAGE_SECRET_KEY}-wrong`,
      }),
    );
    const error: unknown = await wrong
      .head('uploads/a.stl')
      .catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(StorageUnavailableError);
    expect(error).toMatchObject({ $metadata: { httpStatusCode: 403 } });
  });
});
