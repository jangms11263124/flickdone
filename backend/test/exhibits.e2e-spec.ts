import { sql } from 'drizzle-orm';
import request from 'supertest';
import type { ErrorBody } from '../src/common/api-error';
import {
  adminExhibitResponseSchema,
  adminExhibitsResponseSchema,
  audioUrlResponseSchema,
  MAX_AUDIO_BYTES,
  publicExhibitResponseSchema,
  publicExhibitsResponseSchema,
} from '../src/exhibits/exhibits.schema';
import { PUBLIC_IP_LIMIT } from '../src/exhibits/exhibits.service';
import {
  ObjectStorage,
  StorageUnavailableError,
} from '../src/storage/object-storage';
import { FakeObjectStorage } from './support/fake-object-storage';
import {
  createOrderAuthHarness,
  registerAndLogin,
  type OrderAuthHarness,
} from './support/order-auth.fixture';

/** docs/api.md 15장 작품 음성 안내 (-304 동작표 1~22) */
const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

const code = (res: { body: unknown }) => (res.body as ErrorBody).error.code;

describeIfDb('작품 음성 안내 API (e2e)', () => {
  const storage = new FakeObjectStorage();
  let harness: OrderAuthHarness;
  let operator: string;
  let admin: string;
  let customer: string;

  beforeAll(async () => {
    harness = await createOrderAuthHarness((builder) =>
      builder.overrideProvider(ObjectStorage).useValue(storage),
    );
    operator = (await registerAndLogin(harness, 'OPERATOR')).authorization;
    admin = (await registerAndLogin(harness, 'ADMIN')).authorization;
    customer = (await registerAndLogin(harness)).authorization;
  }, 60_000);
  afterAll(() => harness?.close());
  beforeEach(async () => {
    storage.reset();
    await harness.db.execute(sql`DELETE FROM rate_limit_counters`);
    await harness.db.execute(sql`DELETE FROM exhibits`);
  });

  const http = () => request(harness.app.getHttpServer());
  const lookup = (number: string | number) =>
    http().get(`/api/v1/exhibits/${number}`);
  const create = (body: Record<string, unknown>, auth = operator) =>
    http()
      .post('/api/v1/admin/exhibits')
      .set('Authorization', auth)
      .send({
        title: '물레방아',
        description: '나무로 만든 물레방아',
        ...body,
      });
  const patch = (id: string, body: Record<string, unknown>) =>
    http()
      .patch(`/api/v1/admin/exhibits/${id}`)
      .set('Authorization', operator)
      .send(body);
  const audioUrl = (id: string, body: Record<string, unknown> = {}) =>
    http()
      .post(`/api/v1/admin/exhibits/${id}/audio-url`)
      .set('Authorization', operator)
      .send({ contentType: 'audio/mpeg', sizeBytes: 1000, ...body });
  const complete = (id: string, uploadKey: string) =>
    http()
      .post(`/api/v1/admin/exhibits/${id}/audio/complete`)
      .set('Authorization', operator)
      .send({ uploadKey });

  async function exhibit(number: number) {
    const res = await create({ number }).expect(201);
    return adminExhibitResponseSchema.parse(res.body);
  }

  /** audio-url → 브라우저 PUT 흉내 → complete */
  async function withAudio(number: number) {
    const item = await exhibit(number);
    const { uploadKey } = audioUrlResponseSchema.parse(
      (await audioUrl(item.exhibitId).expect(201)).body,
    );
    storage.put(uploadKey, 1000, 'audio/mpeg');
    await complete(item.exhibitId, uploadKey).expect(200);
    return { ...item, uploadKey };
  }

  describe('공개 조회', () => {
    it('1. 음성 있는 번호 → 설명과 5분 재생 주소', async () => {
      const { uploadKey } = await withAudio(12);
      const res = await lookup(12).expect(200);
      expect(publicExhibitResponseSchema.parse(res.body)).toEqual({
        number: 12,
        title: '물레방아',
        artist: null,
        description: '나무로 만든 물레방아',
        audioUrl: `https://storage.test/${uploadKey}?get`,
        imageUrl: null,
        modelUrl: null,
        modelFormat: null,
        orderable: false,
      });
      expect(storage.calls.at(-1)).toEqual({
        op: 'presignGet',
        key: uploadKey,
        options: { contentType: 'audio/mpeg', fileName: '12.mp3' },
      });
    });

    it('1. 앞자리 0은 같은 번호(007 = 7)', async () => {
      await exhibit(7);
      const res = await lookup('007').expect(200);
      expect(publicExhibitResponseSchema.parse(res.body).number).toBe(7);
    });

    it('2. 음성 아직 없음 → audioUrl null, 설명은 그대로', async () => {
      await exhibit(3);
      const res = await lookup(3).expect(200);
      expect(publicExhibitResponseSchema.parse(res.body).audioUrl).toBeNull();
    });

    it('3·4. 없는 번호와 숨긴 작품은 같은 404', async () => {
      const hidden = await exhibit(5);
      await patch(hidden.exhibitId, { hidden: true }).expect(200);
      const missing = await lookup(6).expect(404);
      const hiddenRes = await lookup(5).expect(404);
      expect(code(missing)).toBe('NOT_FOUND');
      expect(hiddenRes.body).toEqual(missing.body);
    });

    it.each(['0', '10000', 'abc', '1e3', '0x10', '-1', '12.5', '%2012'])(
      '5. 1~9999 숫자가 아님(%s) → 400',
      async (value) => {
        const res = await lookup(value).expect(400);
        expect(code(res)).toBe('VALIDATION_FAILED');
      },
    );

    it('6. IP당 한도를 넘으면 429', async () => {
      for (let i = 0; i < PUBLIC_IP_LIMIT.count; i++)
        await lookup(1).expect(404);
      const res = await lookup(1).expect(429);
      expect(code(res)).toBe('RATE_LIMITED');
    });

    it('7. 저장소 설정 없음 → 503', async () => {
      await withAudio(9);
      storage.failures.presignGet = new StorageUnavailableError();
      const res = await lookup(9).expect(503);
      expect(code(res)).toBe('STORAGE_UNAVAILABLE');
    });
  });

  describe('운영자 작품 관리', () => {
    it('8. 로그인 안 함 401, 고객 403', async () => {
      const anonymous = await http().get('/api/v1/admin/exhibits').expect(401);
      expect(code(anonymous)).toBe('LOGIN_REQUIRED');
      const listed = await http()
        .get('/api/v1/admin/exhibits')
        .set('Authorization', customer)
        .expect(403);
      expect(code(listed)).toBe('FORBIDDEN');
      expect(code(await create({ number: 1 }, customer).expect(403))).toBe(
        'FORBIDDEN',
      );
    });

    it('9. 목록은 숨긴 작품 포함, 번호순 (관리자도 가능)', async () => {
      const b = await exhibit(20);
      await exhibit(3);
      await patch(b.exhibitId, { hidden: true }).expect(200);
      const res = await http()
        .get('/api/v1/admin/exhibits')
        .set('Authorization', admin)
        .expect(200);
      const { items } = adminExhibitsResponseSchema.parse(res.body);
      expect(items.map((i) => [i.number, i.hidden])).toEqual([
        [3, false],
        [20, true],
      ]);
    });

    it('10. 등록 → 201, 음성 없음', async () => {
      const item = await exhibit(1);
      expect(item).toMatchObject({
        number: 1,
        title: '물레방아',
        hasAudio: false,
        hidden: false,
      });
      expect(item.exhibitId).toMatch(/^exh_/);
    });

    it('11. 이미 쓰는 번호(숨긴 작품 포함) → 409', async () => {
      const item = await exhibit(4);
      expect(code(await create({ number: 4 }).expect(409))).toBe(
        'EXHIBIT_NUMBER_TAKEN',
      );
      await patch(item.exhibitId, { hidden: true }).expect(200);
      expect(code(await create({ number: 4 }).expect(409))).toBe(
        'EXHIBIT_NUMBER_TAKEN',
      );
    });

    it.each([
      { title: '   ' },
      { description: '' },
      { title: 'a'.repeat(201) },
      { artist: '   ' },
      { artist: 'a'.repeat(101) },
      { description: 'a'.repeat(5001) },
      { number: 0 },
      { number: 10000 },
      { number: 1.5 },
      { extra: 1 },
    ])('12. 잘못된 등록 값 %o → 400', async (body) => {
      const res = await create({ number: 1, ...body }).expect(400);
      expect(code(res)).toBe('VALIDATION_FAILED');
    });

    it('13. 번호·제목·설명 수정', async () => {
      const item = await exhibit(1);
      const res = await patch(item.exhibitId, {
        number: 2,
        title: ' 새 제목 ',
      }).expect(200);
      expect(adminExhibitResponseSchema.parse(res.body)).toMatchObject({
        number: 2,
        title: '새 제목',
        description: '나무로 만든 물레방아',
      });
      await lookup(1).expect(404);
      await lookup(2).expect(200);
    });

    it('23. 작가: 등록(앞뒤 공백 제거) → 목록·상세에 보이고, null이면 지운다', async () => {
      const res = await create({ number: 1, artist: ' 이중섭 ' }).expect(201);
      const item = adminExhibitResponseSchema.parse(res.body);
      expect(item.artist).toBe('이중섭');
      const publicList = await http().get('/api/v1/exhibits').expect(200);
      expect(
        publicExhibitsResponseSchema.parse(publicList.body).items[0]?.artist,
      ).toBe('이중섭');
      const detail = await lookup(1).expect(200);
      expect(publicExhibitResponseSchema.parse(detail.body).artist).toBe(
        '이중섭',
      );
      const cleared = await patch(item.exhibitId, { artist: null }).expect(200);
      expect(adminExhibitResponseSchema.parse(cleared.body).artist).toBeNull();
      expect((await exhibit(2)).artist).toBeNull();
    });

    it('13. 바꿀 값이 없으면 400', async () => {
      const item = await exhibit(1);
      expect(code(await patch(item.exhibitId, {}).expect(400))).toBe(
        'VALIDATION_FAILED',
      );
    });

    it('14. 다른 작품 번호로 바꾸기 → 409, 그대로 남음', async () => {
      await exhibit(1);
      const b = await exhibit(2);
      expect(code(await patch(b.exhibitId, { number: 1 }).expect(409))).toBe(
        'EXHIBIT_NUMBER_TAKEN',
      );
      await lookup(2).expect(200);
    });

    it('15. 숨기기 → 다시 보이기', async () => {
      const item = await exhibit(8);
      const hidden = await patch(item.exhibitId, { hidden: true }).expect(200);
      expect(adminExhibitResponseSchema.parse(hidden.body).hidden).toBe(true);
      await lookup(8).expect(404);
      await patch(item.exhibitId, { hidden: false }).expect(200);
      await lookup(8).expect(200);
    });

    it('16. 없는 작품 id → 404', async () => {
      expect(code(await patch('exh_missing', { title: 'x' }).expect(404))).toBe(
        'NOT_FOUND',
      );
      await audioUrl('exh_missing').expect(404);
      await complete('exh_missing', `exhibits/${'a'.repeat(32)}.mp3`).expect(
        404,
      );
    });

    it('17. 같은 번호 동시 등록 → 하나만 201', async () => {
      const results = await Promise.all(
        Array.from({ length: 5 }, () => create({ number: 77 })),
      );
      const statuses = results.map((r) => r.status).sort((a, b) => a - b);
      expect(statuses).toEqual([201, 409, 409, 409, 409]);
    });
  });

  describe('음성 올리기', () => {
    it('18. 서명 PUT 주소(5분), 키는 exhibits/', async () => {
      const item = await exhibit(1);
      const res = await audioUrl(item.exhibitId).expect(201);
      const body = audioUrlResponseSchema.parse(res.body);
      expect(body.uploadKey).toMatch(/^exhibits\/[0-9a-f]{32}\.mp3$/);
      expect(body.uploadUrl).toBe(`https://storage.test/${body.uploadKey}?put`);
      const ttl = Date.parse(body.expiresAt) - Date.now();
      expect(ttl).toBeGreaterThan(290_000);
      expect(ttl).toBeLessThanOrEqual(300_000);
    });

    it('19. MP3가 아니면 400, 20MB 초과면 413', async () => {
      const item = await exhibit(1);
      expect(
        code(
          await audioUrl(item.exhibitId, { contentType: 'audio/wav' }).expect(
            400,
          ),
        ),
      ).toBe('VALIDATION_FAILED');
      expect(
        code(
          await audioUrl(item.exhibitId, {
            sizeBytes: MAX_AUDIO_BYTES + 1,
          }).expect(413),
        ),
      ).toBe('FILE_TOO_LARGE');
      await audioUrl(item.exhibitId, { sizeBytes: MAX_AUDIO_BYTES }).expect(
        201,
      );
    });

    it('20. complete → 연결되고, 다시 올리면 새 음성으로 교체', async () => {
      const item = await withAudio(1);
      const listed = await http()
        .get('/api/v1/admin/exhibits')
        .set('Authorization', operator)
        .expect(200);
      expect(
        adminExhibitsResponseSchema.parse(listed.body).items[0]?.hasAudio,
      ).toBe(true);
      const { uploadKey } = audioUrlResponseSchema.parse(
        (await audioUrl(item.exhibitId).expect(201)).body,
      );
      storage.put(uploadKey, 2000, 'audio/mpeg');
      await complete(item.exhibitId, uploadKey).expect(200);
      const res = await lookup(1).expect(200);
      expect(publicExhibitResponseSchema.parse(res.body).audioUrl).toBe(
        `https://storage.test/${uploadKey}?get`,
      );
    });

    it('21. PUT 없이 complete → 409, 연결 안 함', async () => {
      const item = await exhibit(1);
      const { uploadKey } = audioUrlResponseSchema.parse(
        (await audioUrl(item.exhibitId).expect(201)).body,
      );
      expect(code(await complete(item.exhibitId, uploadKey).expect(409))).toBe(
        'UPLOAD_NOT_FOUND',
      );
      expect(
        publicExhibitResponseSchema.parse((await lookup(1).expect(200)).body)
          .audioUrl,
      ).toBeNull();
    });

    it.each([
      {
        put: [1000, 'audio/wav'],
        status: 400,
        error: 'UNSUPPORTED_FILE_FORMAT',
      },
      { put: [1000, null], status: 400, error: 'UNSUPPORTED_FILE_FORMAT' },
      {
        put: [MAX_AUDIO_BYTES + 1, 'audio/mpeg'],
        status: 413,
        error: 'FILE_TOO_LARGE',
      },
    ] as const)(
      '22. 올라간 파일이 $put → $status, 연결 안 함',
      async ({ put, status, error }) => {
        const item = await exhibit(1);
        const { uploadKey } = audioUrlResponseSchema.parse(
          (await audioUrl(item.exhibitId).expect(201)).body,
        );
        storage.put(uploadKey, put[0], put[1]);
        expect(
          code(await complete(item.exhibitId, uploadKey).expect(status)),
        ).toBe(error);
        expect(
          publicExhibitResponseSchema.parse((await lookup(1).expect(200)).body)
            .audioUrl,
        ).toBeNull();
      },
    );

    it('22. exhibits/ 키 모양이 아니면 400 (다른 파일 연결 차단)', async () => {
      const item = await exhibit(1);
      for (const key of [
        'files/abc.stl',
        `exhibits/${'a'.repeat(32)}.wav`,
        '../x',
      ])
        expect(code(await complete(item.exhibitId, key).expect(400))).toBe(
          'VALIDATION_FAILED',
        );
    });
  });
});
