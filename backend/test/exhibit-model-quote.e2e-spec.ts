import { and, eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { quoteResponseSchema } from '../src/ai/quote-intake.schema';
import type { ErrorBody } from '../src/common/api-error';
import * as s from '../src/db/schema';
import { EXHIBIT_DISPLAY_PREVIEW_SETTINGS_HASH } from '../src/files/analysis-request';
import { writePolicySnapshot } from '../src/db/seed/import-policy';
import {
  adminExhibitResponseSchema,
  adminExhibitsResponseSchema,
  audioUrlResponseSchema,
  EXHIBIT_ASSETS,
  exhibitDonationEstimateSchema,
  publicExhibitResponseSchema,
  publicExhibitsResponseSchema,
} from '../src/exhibits/exhibits.schema';
import { ObjectStorage } from '../src/storage/object-storage';
import { FakeObjectStorage } from './support/fake-object-storage';
import {
  createOrderAuthHarness,
  registerAndLogin,
  type OrderAuthHarness,
} from './support/order-auth.fixture';
import { samplePricingPolicy } from './support/pricing-policy.sample';
import { measured } from './support/quote-calculation.fixture';
import { wallStatus } from './support/dfm-measurement-status.fixture';
import { estimateResponseSchema } from '../src/quotes/quote.schema';
import { byCodeUnit } from './support/compare';

/** docs/api.md 15장 작품 사진·3D 모델·주문하기 (-359 동작표 1~15) */
const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

const code = (res: { body: unknown }) => (res.body as ErrorBody).error.code;

type Asset = 'image' | 'model';

describeIfDb('작품 사진·모델·주문하기 API (e2e)', () => {
  const storage = new FakeObjectStorage();
  let harness: OrderAuthHarness;
  let operator: string;
  let customer: string;
  let customerId: string;

  beforeAll(async () => {
    harness = await createOrderAuthHarness((builder) =>
      builder.overrideProvider(ObjectStorage).useValue(storage),
    );
    await harness.db.transaction((tx) =>
      writePolicySnapshot(tx, samplePricingPolicy, {}),
    );
    operator = (await registerAndLogin(harness, 'OPERATOR')).authorization;
    const buyer = await registerAndLogin(harness);
    customer = buyer.authorization;
    customerId = buyer.user.id;
  }, 60_000);
  afterAll(() => harness?.close());
  beforeEach(async () => {
    storage.reset();
    await harness.db.execute(sql`DELETE FROM rate_limit_counters`);
    await harness.db.execute(sql`DELETE FROM exhibits`);
  });

  const http = () => request(harness.app.getHttpServer());
  const lookup = (number: number) => http().get(`/api/v1/exhibits/${number}`);
  const patch = (id: string, body: Record<string, unknown>) =>
    http()
      .patch(`/api/v1/admin/exhibits/${id}`)
      .set('Authorization', operator)
      .send(body);
  const uploadUrl = (id: string, asset: Asset, body: Record<string, unknown>) =>
    http()
      .post(`/api/v1/admin/exhibits/${id}/${asset}-url`)
      .set('Authorization', operator)
      .send({ sizeBytes: 1000, ...body });
  const complete = (id: string, asset: Asset, uploadKey: string) =>
    http()
      .post(`/api/v1/admin/exhibits/${id}/${asset}/complete`)
      .set('Authorization', operator)
      .send({ uploadKey });
  const order = (number: number, auth: string | null = customer) => {
    const req = http().post(`/api/v1/exhibits/${number}/quote`);
    return auth ? req.set('Authorization', auth) : req;
  };
  const customerFiles = () =>
    harness.db
      .select()
      .from(s.uploadedFiles)
      .where(eq(s.uploadedFiles.ownerId, customerId));

  async function exhibit(number: number) {
    const res = await http()
      .post('/api/v1/admin/exhibits')
      .set('Authorization', operator)
      .send({ number, title: '청자 매병', description: '고려 청자' })
      .expect(201);
    return adminExhibitResponseSchema.parse(res.body);
  }

  /** upload-url → 브라우저 PUT 흉내 → complete. 올린 키를 돌려준다 */
  async function upload(id: string, asset: Asset, contentType: string) {
    const { uploadKey } = audioUrlResponseSchema.parse(
      (await uploadUrl(id, asset, { contentType }).expect(201)).body,
    );
    storage.put(uploadKey, 1000, contentType);
    await complete(id, asset, uploadKey).expect(200);
    return uploadKey;
  }

  const defaults = {
    materialCode: 'STD_GREY',
    finishCodes: ['SANDING'],
    layerHeightMm: 0.05,
  };

  /** 모델·기본 조건·저작권 확인까지 마친 주문 가능한 작품 */
  async function orderableExhibit(number: number) {
    const item = await exhibit(number);
    const modelKey = await upload(item.exhibitId, 'model', 'model/stl');
    const res = await patch(item.exhibitId, {
      quoteDefaults: defaults,
      rightsNote: '작가 1900년 사망, 모델은 직접 제작(CC0)',
    }).expect(200);
    expect(adminExhibitResponseSchema.parse(res.body).orderable).toBe(true);
    return { ...item, modelKey };
  }

  describe('사진·모델 올리기', () => {
    it('1. 사진 → 공개 상세에 5분짜리 사진 주소', async () => {
      const item = await exhibit(1);
      const key = await upload(item.exhibitId, 'image', 'image/png');
      expect(key).toMatch(/^exhibits\/[0-9a-f]{32}\.png$/);
      const res = await lookup(1).expect(200);
      expect(publicExhibitResponseSchema.parse(res.body).imageUrl).toBe(
        `https://storage.test/${key}?get`,
      );
      expect(storage.calls).toContainEqual({
        op: 'presignGet',
        key,
        options: { contentType: 'image/png', fileName: '1.png' },
      });
    });

    it('2. 사진 형식·크기·키 검사', async () => {
      const item = await exhibit(1);
      const gif = await uploadUrl(item.exhibitId, 'image', {
        contentType: 'image/gif',
      }).expect(400);
      expect(code(gif)).toBe('VALIDATION_FAILED');
      const large = await uploadUrl(item.exhibitId, 'image', {
        contentType: 'image/jpeg',
        sizeBytes: EXHIBIT_ASSETS.image.maxBytes + 1,
      }).expect(413);
      expect(code(large)).toBe('FILE_TOO_LARGE');
      // 음성 키를 사진으로 연결할 수 없다
      const audioKey = `exhibits/${'a'.repeat(32)}.mp3`;
      const wrongKey = await complete(item.exhibitId, 'image', audioKey).expect(
        400,
      );
      expect(code(wrongKey)).toBe('VALIDATION_FAILED');
      const { uploadKey } = audioUrlResponseSchema.parse(
        (
          await uploadUrl(item.exhibitId, 'image', {
            contentType: 'image/png',
          }).expect(201)
        ).body,
      );
      storage.put(uploadKey, 1000, 'image/jpeg');
      const mismatch = await complete(
        item.exhibitId,
        'image',
        uploadKey,
      ).expect(400);
      expect(code(mismatch)).toBe('UNSUPPORTED_FILE_FORMAT');
    });

    it('3. 모델(OBJ) → 저작권 확인 뒤에만 공개 상세에 화면용 미리보기(STL) 주소, 100MB 초과 413', async () => {
      const item = await exhibit(1);
      const key = await upload(item.exhibitId, 'model', 'model/obj');
      const detail = async () =>
        publicExhibitResponseSchema.parse((await lookup(1).expect(200)).body);
      const hidden = { modelUrl: null, modelFormat: null, orderable: false };
      expect(await detail()).toMatchObject(hidden);
      await patch(item.exhibitId, { rightsNote: '퍼블릭 도메인' }).expect(200);
      // 기본 조건이 없어도 저작권을 확인하면 분석해 화면용 미리보기를 만든다. 분석 전에는 3D가 없다
      // (로그인 없이 부르므로 출력용 원본은 주지 않는다, S15P31D110-452)
      expect(await detail()).toMatchObject(hidden);
      const [estimate] = await harness.db
        .select()
        .from(s.uploadedFiles)
        .where(eq(s.uploadedFiles.uploadKey, `exhibit-estimate:${key}`));
      const [event] = await harness.db
        .select({ payload: s.outboxEvents.payload })
        .from(s.outboxEvents)
        .where(eq(s.outboxEvents.aggregateId, estimate!.currentAnalysisJobId!)); // NOSONAR 단언을 빼면 tsc 오류(strictNullChecks)
      expect(event?.payload).toMatchObject({
        settings: { displayPreview: true, displayPreviewFaces: 100_000 },
      });
      const display = `analyses/${estimate!.id}/preview-mm.stl`;
      // 워커가 대기 작업을 끝낸 것처럼: 대기 작업을 닫고 미리보기가 있는 성공 결과를 붙인다
      await harness.db
        .update(s.analysisJobs)
        .set({ status: 'FAILED', finishedAt: new Date() })
        .where(eq(s.analysisJobs.fileId, estimate!.id));
      await measured(harness, estimate!, { previewStorageKey: display }); // NOSONAR 단언을 빼면 tsc 오류(TS2345 undefined)
      expect(await detail()).toMatchObject({
        modelUrl: `https://storage.test/${display}?get`,
        modelFormat: 'STL',
        orderable: false, // 기본 조건이 없다
      });
      // 설정이 다른 옛 분석(여기서는 시험용 해시)이면 작품을 다시 저장할 때 다시 분석한다(!475 리뷰 P3).
      // 지금 설정으로 끝난 분석이면 다시 저장해도 새로 요청하지 않는다
      const currentJob = async () =>
        (
          await harness.db
            .select({ job: s.uploadedFiles.currentAnalysisJobId })
            .from(s.uploadedFiles)
            .where(eq(s.uploadedFiles.id, estimate!.id))
        )[0]?.job;
      const measuredJob = await currentJob();
      await patch(item.exhibitId, { title: '별이 빛나는 밤' }).expect(200);
      const requeued = await currentJob();
      expect(requeued).not.toBe(measuredJob);
      const [again] = await harness.db
        .select({ payload: s.outboxEvents.payload })
        .from(s.outboxEvents)
        .where(eq(s.outboxEvents.aggregateId, requeued!)); // NOSONAR 단언을 빼면 tsc 오류(strictNullChecks)
      expect(again?.payload).toMatchObject({
        settings: { displayPreview: true, displayPreviewFaces: 100_000 },
      });
      await harness.db
        .update(s.analysisJobs)
        .set({ status: 'FAILED', finishedAt: new Date() })
        .where(eq(s.analysisJobs.id, requeued!)); // NOSONAR 단언을 빼면 tsc 오류(strictNullChecks)
      const fresh = await measured(
        harness,
        estimate! /* NOSONAR 빼면 tsc 오류(TS2345) */,
        {
          previewStorageKey: display,
          settingsHash: EXHIBIT_DISPLAY_PREVIEW_SETTINGS_HASH,
        },
      );
      await patch(item.exhibitId, { title: '별밤' }).expect(200);
      expect(await currentJob()).toBe(fresh.job.id);
      await patch(item.exhibitId, { rightsNote: null }).expect(200);
      expect(await detail()).toMatchObject(hidden);
      const large = await uploadUrl(item.exhibitId, 'model', {
        contentType: 'model/stl',
        sizeBytes: EXHIBIT_ASSETS.model.maxBytes + 1,
      }).expect(413);
      expect(code(large)).toBe('FILE_TOO_LARGE');
    });
  });

  describe('기본 조건·저작권 확인', () => {
    it('4. 기본 조건 저장(필수 후공정은 빼고), null이면 지움', async () => {
      const item = await exhibit(1);
      const res = await patch(item.exhibitId, {
        quoteDefaults: { ...defaults, finishCodes: ['BASIC', 'SANDING'] },
      }).expect(200);
      expect(adminExhibitResponseSchema.parse(res.body).quoteDefaults).toEqual(
        defaults,
      );
      const cleared = await patch(item.exhibitId, {
        quoteDefaults: null,
      }).expect(200);
      expect(
        adminExhibitResponseSchema.parse(cleared.body).quoteDefaults,
      ).toBeNull();
    });

    it.each([
      [{ materialCode: 'NO_SUCH' }, 'VALIDATION_FAILED'],
      [{ layerHeightMm: 0.3 }, 'VALIDATION_FAILED'],
      [{ finishCodes: ['CLEAR_COAT'] }, 'MATERIAL_FINISH_INCOMPATIBLE'],
    ])(
      '5. 지금 정책에 맞지 않는 기본 조건 %o → 400, 저장 안 함',
      async (change, error) => {
        const item = await exhibit(1);
        const res = await patch(item.exhibitId, {
          quoteDefaults: { ...defaults, ...change },
        }).expect(400);
        expect(code(res)).toBe(error);
        const listed = await http()
          .get('/api/v1/admin/exhibits')
          .set('Authorization', operator)
          .expect(200);
        expect(
          adminExhibitsResponseSchema.parse(listed.body).items[0]
            ?.quoteDefaults,
        ).toBeNull();
      },
    );

    it('6. 저작권 근거를 적으면 확인 시각 기록, null이면 취소', async () => {
      const item = await exhibit(1);
      const confirmed = adminExhibitResponseSchema.parse(
        (
          await patch(item.exhibitId, { rightsNote: ' 퍼블릭 도메인 ' }).expect(
            200,
          )
        ).body,
      );
      expect(confirmed.rightsNote).toBe('퍼블릭 도메인');
      expect(confirmed.rightsConfirmedAt).not.toBeNull();
      const cancelled = adminExhibitResponseSchema.parse(
        (await patch(item.exhibitId, { rightsNote: null }).expect(200)).body,
      );
      expect(cancelled).toMatchObject({
        rightsNote: null,
        rightsConfirmedAt: null,
      });
    });

    it('7. 기본 조건·저작권 확인 중 하나라도 없거나 숨기면 주문 불가', async () => {
      const item = await orderableExhibit(1);
      for (const change of [{ quoteDefaults: null }, { rightsNote: null }]) {
        const res = await patch(item.exhibitId, change).expect(200);
        expect(adminExhibitResponseSchema.parse(res.body).orderable).toBe(
          false,
        );
        await patch(item.exhibitId, {
          quoteDefaults: defaults,
          rightsNote: '확인',
        }).expect(200);
      }
      const hidden = await patch(item.exhibitId, { hidden: true }).expect(200);
      expect(adminExhibitResponseSchema.parse(hidden.body).orderable).toBe(
        false,
      );
    });
  });

  describe('공개 목록', () => {
    it('8. 숨긴 작품 빼고 번호순, 사진 주소·주문 가능 여부', async () => {
      const b = await exhibit(20);
      const key = await upload(b.exhibitId, 'image', 'image/webp');
      await orderableExhibit(3);
      const hidden = await exhibit(9);
      await patch(hidden.exhibitId, { hidden: true }).expect(200);
      const res = await http().get('/api/v1/exhibits').expect(200);
      expect(publicExhibitsResponseSchema.parse(res.body).items).toEqual([
        {
          number: 3,
          title: '청자 매병',
          artist: null,
          imageUrl: null,
          orderable: true,
        },
        {
          number: 20,
          title: '청자 매병',
          artist: null,
          imageUrl: `https://storage.test/${key}?get`,
          orderable: false,
        },
      ]);
    });
  });

  describe('주문하기', () => {
    it('9. 로그인 안 함 401, 운영자 403', async () => {
      await orderableExhibit(1);
      expect(code(await order(1, null).expect(401))).toBe('LOGIN_REQUIRED');
      expect(code(await order(1, operator).expect(403))).toBe('FORBIDDEN');
    });

    it('10. 없거나 숨긴 번호 404, 조건이 빠진 작품 409', async () => {
      const item = await orderableExhibit(1);
      expect(code(await order(2).expect(404))).toBe('NOT_FOUND');
      await patch(item.exhibitId, { rightsNote: null }).expect(200);
      expect(code(await order(1).expect(409))).toBe('EXHIBIT_NOT_ORDERABLE');
      await patch(item.exhibitId, { hidden: true }).expect(200);
      expect(code(await order(1).expect(404))).toBe('NOT_FOUND');
    });

    it('11. 모델을 본인 파일(mm)로 복사·분석 요청하고 기본 조건 DRAFT 견적', async () => {
      const item = await orderableExhibit(1);
      const before = (await customerFiles()).length;
      const quote = quoteResponseSchema.parse(
        (await order(1).expect(201)).body,
      );
      expect(quote.status).toBe('DRAFT');
      expect(quote.items).toHaveLength(1);
      expect(quote.items[0]?.options).toEqual({ ...defaults, quantity: 1 });
      expect(quote.items[0]?.file.name).toBe('exhibit-1.stl');
      const files = await customerFiles();
      expect(files).toHaveLength(before + 1);
      const file = files.find((f) => f.uploadKey === item.modelKey)!;
      expect(file).toMatchObject({
        kind: 'MODEL',
        format: 'STL',
        unit: 'MM',
        status: 'UPLOADED',
        originalName: 'exhibit-1.stl',
        sizeBytes: 1000,
      });
      expect(file.storageKey).toMatch(/^files\//);
      const jobs = await harness.db
        .select()
        .from(s.analysisJobs)
        .where(
          and(
            eq(s.analysisJobs.fileId, file.id),
            eq(s.analysisJobs.status, 'QUEUED'),
          ),
        );
      expect(jobs).toHaveLength(1);

      // 작품 복사본은 고객 파일이어도 원본을 주지 않는다. 화면용 PREVIEW와 운영자 받기는 그대로 (S15P31D110-452)
      const download = (auth: string, query = '') =>
        http()
          .get(`/api/v1/files/${file.publicId}/download-url${query}`)
          .set('Authorization', auth);
      const denied = await download(customer).expect(403);
      expect((denied.body as ErrorBody).error.code).toBe(
        'FILE_DOWNLOAD_NOT_ALLOWED',
      );
      // 화면용 미리보기는 분석이 끝나야 생긴다. 그 전에는 원본 대신 기다리게 한다
      const pending = await download(customer, '?purpose=PREVIEW').expect(409);
      expect((pending.body as ErrorBody).error).toMatchObject({
        code: 'FILE_NOT_READY',
        details: { reason: 'PREVIEW_PENDING' },
      });
      await download(operator).expect(200);
    });

    it('12. 다시 주문하면 새 견적, 파일은 다시 씀 (동시에 눌러도 하나)', async () => {
      await orderableExhibit(1);
      const before = (await customerFiles()).length;
      const results = await Promise.all([order(1), order(1), order(1)]);
      expect(results.map((r) => r.status)).toEqual([201, 201, 201]);
      const quoteNos = results.map(
        (r) => quoteResponseSchema.parse(r.body).quoteNo,
      );
      expect(new Set(quoteNos).size).toBe(3);
      expect(await customerFiles()).toHaveLength(before + 1);
    });

    it('13. 단가 정책이 바뀌어 기본 조건이 안 맞으면 400, 파일은 남아 다음에 다시 씀', async () => {
      await orderableExhibit(1);
      const before = (await customerFiles()).length;
      await harness.db
        .update(s.materials)
        .set({ active: false })
        .where(eq(s.materials.code, 'STD_GREY'));
      try {
        expect(code(await order(1).expect(400))).toBe('VALIDATION_FAILED');
      } finally {
        await harness.db
          .update(s.materials)
          .set({ active: true })
          .where(eq(s.materials.code, 'STD_GREY'));
      }
      await order(1).expect(201);
      expect(await customerFiles()).toHaveLength(before + 1);
    });

    it('14. 저장소에 모델이 없으면 409, 파일을 만들지 않음', async () => {
      await orderableExhibit(1);
      const before = (await customerFiles()).length;
      storage.vanishBeforeCopy = true;
      expect(code(await order(1).expect(409))).toBe('EXHIBIT_NOT_ORDERABLE');
      expect(await customerFiles()).toHaveLength(before);
    });

    it('15. 모델을 바꾸면 새 모델을 복사한다', async () => {
      const item = await orderableExhibit(1);
      await order(1).expect(201);
      const before = (await customerFiles()).length;
      const next = await upload(item.exhibitId, 'model', 'model/obj');
      await order(1).expect(201);
      const files = await customerFiles();
      expect(files).toHaveLength(before + 1);
      expect(files.find((f) => f.uploadKey === next)?.format).toBe('OBJ');
    });
  });

  async function source(modelKey: string) {
    const [file] = await harness.db
      .select()
      .from(s.uploadedFiles)
      .where(eq(s.uploadedFiles.uploadKey, `exhibit-estimate:${modelKey}`));
    if (!file) throw new Error('작품 분석용 복사본이 없습니다');
    return file;
  }

  async function analyzed(file: typeof s.uploadedFiles.$inferSelect) {
    // 실제 워커가 하듯 대기 작업을 종료한 뒤 현재 버전의 측정 결과를 준비한다.
    await harness.db
      .update(s.analysisJobs)
      .set({ status: 'FAILED', finishedAt: new Date() })
      .where(
        and(
          eq(s.analysisJobs.fileId, file.id),
          eq(s.analysisJobs.status, 'QUEUED'),
        ),
      );
    return measured(harness, file, {
      wallLocalMinMm: '2',
      measurementStatus: wallStatus('PROBED'),
    });
  }

  describe('공개 기부 금액', () => {
    const estimate = (number: number) =>
      http().get(`/api/v1/exhibits/${number}/donation-estimate`);

    it('모델이 없으면 0원 대신 금액 없음, 없는·숨긴 작품은 같은 404', async () => {
      const item = await exhibit(91);
      expect((await estimate(91).expect(200)).body).toEqual({
        status: 'UNAVAILABLE',
        reason: 'MODEL_MISSING',
      });
      await patch(item.exhibitId, { hidden: true }).expect(200);
      expect((await estimate(91).expect(404)).body).toEqual(
        (await estimate(92).expect(404)).body,
      );
    });

    it('운영자 저장이 분석을 한 번만 요청하고 공개 조회는 파일·견적·작업을 만들지 않는다', async () => {
      const item = await orderableExhibit(91);
      const file = await source(item.modelKey);
      expect(file.ownerId).not.toBe(customerId);
      const beforeFiles = await harness.db.select().from(s.uploadedFiles);
      const beforeJobs = await harness.db.select().from(s.analysisJobs);
      const beforeQuotes = await harness.db.select().from(s.quotes);
      expect((await estimate(91).expect(200)).body).toEqual({
        status: 'PREPARING',
      });
      await estimate(91).expect(200);
      await Promise.all([
        patch(item.exhibitId, { description: '설명 수정' }).expect(200),
        patch(item.exhibitId, { quoteDefaults: defaults }).expect(200),
      ]);
      expect(await harness.db.select().from(s.uploadedFiles)).toHaveLength(
        beforeFiles.length,
      );
      expect(await harness.db.select().from(s.analysisJobs)).toHaveLength(
        beforeJobs.length,
      );
      expect(await harness.db.select().from(s.quotes)).toHaveLength(
        beforeQuotes.length,
      );
    });

    it('일반 견적의 같은 기본 조건 1개와 부가세 포함 금액이 같으며 내부 정보는 공개하지 않는다', async () => {
      const item = await orderableExhibit(91);
      await analyzed(await source(item.modelKey));
      const result = exhibitDonationEstimateSchema.parse(
        (await estimate(91).expect(200)).body,
      );
      expect(result.status).toBe('READY');
      if (result.status !== 'READY') throw new Error('금액 계산 실패');
      const quote = quoteResponseSchema.parse(
        (await order(91).expect(201)).body,
      );
      const file = (await customerFiles()).find(
        (entry) => entry.uploadKey === item.modelKey,
      )!;
      await analyzed(file);
      const normal = estimateResponseSchema.parse(
        (
          await http()
            .post(`/api/v1/quotes/${quote.quoteNo}/estimate`)
            .set('Authorization', customer)
            .send({})
            .expect(200)
        ).body,
      );
      expect(result.amountKrw).toBe(normal.summary.totalWithVat);
      expect(Object.keys(result).sort(byCodeUnit)).toEqual(
        [
          'status',
          'amountKrw',
          'quantity',
          'vatIncluded',
          'materialName',
          'finishNames',
          'layerHeightMm',
        ].sort(byCodeUnit),
      );
      expect(result).toMatchObject({
        quantity: 1,
        vatIncluded: true,
        layerHeightMm: 0.05,
      });
    });

    it('기본 후공정과 현재 단가 정책 변경을 다시 계산하고 모델 교체 뒤에는 옛 금액을 쓰지 않는다', async () => {
      const item = await orderableExhibit(91);
      await analyzed(await source(item.modelKey));
      const first = (await estimate(91).expect(200)).body as {
        amountKrw: number;
      };
      await patch(item.exhibitId, {
        quoteDefaults: { ...defaults, finishCodes: [] },
      }).expect(200);
      const second = (await estimate(91).expect(200)).body as {
        amountKrw: number;
      };
      expect(second.amountKrw).toBeLessThan(first.amountKrw);
      const changed = structuredClone(samplePricingPolicy);
      changed.settings.PRICING.margin_rate += 1;
      await harness.db
        .update(s.pricingPolicies)
        .set({ snapshot: changed })
        .where(eq(s.pricingPolicies.status, 'ACTIVE'));
      try {
        expect(
          (
            exhibitDonationEstimateSchema.parse(
              (await estimate(91).expect(200)).body,
            ) as { amountKrw: number }
          ).amountKrw,
        ).toBeGreaterThan(second.amountKrw);
      } finally {
        await harness.db
          .update(s.pricingPolicies)
          .set({ snapshot: samplePricingPolicy })
          .where(eq(s.pricingPolicies.status, 'ACTIVE'));
      }
      await upload(item.exhibitId, 'model', 'model/obj');
      expect((await estimate(91).expect(200)).body).toEqual({
        status: 'PREPARING',
      });
      await patch(item.exhibitId, { rightsNote: null }).expect(200);
      expect((await estimate(91).expect(200)).body).toEqual({
        status: 'UNAVAILABLE',
        reason: 'CONDITIONS_UNAVAILABLE',
      });
    });

    it('분석 실패와 검토가 필요한 결과에는 금액을 확정해 보여주지 않는다', async () => {
      const item = await orderableExhibit(91);
      const file = await source(item.modelKey);
      await harness.db
        .update(s.analysisJobs)
        .set({ status: 'FAILED', finishedAt: new Date() })
        .where(eq(s.analysisJobs.fileId, file.id));
      expect((await estimate(91).expect(200)).body).toEqual({
        status: 'UNAVAILABLE',
        reason: 'ANALYSIS_REQUIRED',
      });
      await measured(harness, file, { isWatertight: false });
      expect(
        exhibitDonationEstimateSchema.parse(
          (await estimate(91).expect(200)).body,
        ).status,
      ).toBe('UNAVAILABLE');
    });
  });
});
