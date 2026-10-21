import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { sha256Hex } from '../src/auth/auth-crypto';
import {
  IntakeProvider,
  type Extraction,
  type IntakeInput,
  type Proposal,
} from '../src/ai/intake.types';
import { GUEST_COOKIE } from '../src/ai/intake-authentication';
import {
  interpretResponseSchema,
  quoteResponseSchema,
} from '../src/ai/quote-intake.schema';
import { configureHttp } from '../src/common/openapi';
import { DRIZZLE } from '../src/db/drizzle.module';
import * as s from '../src/db/schema';
import { importPolicy } from '../src/db/seed/import-policy';
import { policyFileSchema } from '../src/db/seed/policy-file';
import { createLocalTestDatabase } from './support/local-test-database';
import { intakeExtraction } from './support/intake.fixture';

type Database = Awaited<ReturnType<typeof createLocalTestDatabase>>;
type Reply = Proposal & {
  round: number;
  needsReview: boolean;
  manualInputRequired: boolean;
  stale: boolean;
  specUnreviewed: boolean;
  roundLimitReached?: boolean;
};
type QuoteReply = {
  quoteNo: string;
  status: string;
  needsReview: boolean;
  items: {
    itemNo: number;
    options: {
      materialCode: string | null;
      quantity: number | null;
      finishCodes: string[];
      layerHeightMm: number | null;
    };
  }[];
};
let context: Database;
let app: INestApplication<App>;
let jwt: JwtService;
const complete = jest.fn<
  ReturnType<IntakeProvider['complete']>,
  Parameters<IntakeProvider['complete']>
>();
const calls: IntakeInput[] = [];
const output = (raw: Extraction) => ({
  rawOutput: JSON.stringify(raw),
  model: 'fake-qwen-integration',
  latencyMs: 3,
});
const extract = (input: IntakeInput): Extraction => {
  const raw = intakeExtraction();
  raw.items = input.items.map((item) => ({
    ...structuredClone(raw.items[0]!),
    line_ref: `ITEM-${item.itemNo}`,
    file_ref: item.fileRef,
  }));
  if (!input.items.length)
    raw.items = intakeExtraction({ line_ref: 'NEW-1', file_ref: null }).items;
  return raw;
};
async function fixture(
  options: {
    current?: { materialCode: string; quantity: number; finishCodes: string[] };
    files?: number;
  } = {},
) {
  const id = randomUUID();
  const publicId = `usr_${id.slice(0, 18)}`;
  await context.db.insert(s.users).values({
    id,
    publicId,
    email: `${id}@example.invalid`,
    role: 'CUSTOMER',
    status: 'ACTIVE',
  });
  const token = await jwt.signAsync({ sub: publicId, tv: 0 });
  const files = [];
  for (let index = 0; index < (options.files ?? 1); index++) {
    const fileId = randomUUID();
    const publicFileId = `fil_${fileId.slice(0, 18)}`;
    await context.db.insert(s.uploadedFiles).values({
      id: fileId,
      publicId: publicFileId,
      ownerId: id,
      kind: 'MODEL',
      format: 'STL',
      unit: 'MM',
      status: 'UPLOADED',
      uploadKey: `test/${fileId}`,
      originalName: `case-${index}.stl`,
    });
    files.push({ id: fileId, publicId: publicFileId });
  }
  const created = await request(app.getHttpServer())
    .post('/api/v1/quotes')
    .auth(token, { type: 'bearer' })
    .send({
      requestText: '투명 레진 2개',
      items: files.map((file) => ({
        fileId: file.publicId,
        ...options.current,
      })),
    })
    .expect(201);
  return { id, token, files, quote: created.body as QuoteReply };
}
function interpret(token: string, quoteNo: string, text = '투명 레진 2개') {
  return request(app.getHttpServer())
    .post(`/api/v1/quotes/${quoteNo}/interpret`)
    .auth(token, { type: 'bearer' })
    .send({ text });
}

describe('AI 접수 → 고객 PATCH → PostgreSQL (실제 모델 호출 없음)', () => {
  beforeAll(async () => {
    context = await createLocalTestDatabase();
    const policy = policyFileSchema.parse(
      JSON.parse(
        readFileSync(
          resolve(__dirname, 'support/intake-policy.sample.json'),
          'utf8',
        ),
      ),
    );
    await context.db.transaction((tx) => importPolicy(tx, policy));
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DRIZZLE)
      .useValue(context.db)
      .overrideProvider(IntakeProvider)
      .useValue({ complete })
      .compile();
    app = module.createNestApplication<INestApplication<App>>();
    configureHttp(app);
    await app.init();
    jwt = app.get(JwtService);
  }, 120000);
  afterAll(async () => {
    await app?.close();
    await context?.dispose();
  });
  beforeEach(() => {
    calls.length = 0;
    complete.mockReset();
    complete.mockImplementation((input) => {
      calls.push(structuredClone(input));
      return Promise.resolve(output(extract(input)));
    });
  });

  it('제안만 반환하고 고객 PATCH 후에만 저장·재조회되며 로그에는 보류 제안을 구조화해 저장하지 않는다', async () => {
    const f = await fixture();
    const path = `/api/v1/quotes/${f.quote.quoteNo}`;
    const response = await interpret(f.token, f.quote.quoteNo).expect(200);
    const proposal = response.body as Reply;
    expect(() =>
      interpretResponseSchema.parse(response.body as unknown),
    ).not.toThrow();
    expect(proposal.items[0]?.fields).toEqual({
      materialCode: 'CLEAR',
      quantity: 2,
    });
    expect(proposal.missing).toEqual([]);
    const before = await request(app.getHttpServer())
      .get(path)
      .auth(f.token, { type: 'bearer' })
      .expect(200);
    expect(
      (before.body as QuoteReply).items[0]?.options.materialCode,
    ).toBeNull();
    await request(app.getHttpServer())
      .patch(`${path}/items/1`)
      .auth(f.token, { type: 'bearer' })
      .send(proposal.items[0]!.fields)
      .expect(200);
    const after = await request(app.getHttpServer())
      .get(path)
      .auth(f.token, { type: 'bearer' })
      .expect(200);
    expect((after.body as QuoteReply).items[0]?.options).toMatchObject({
      materialCode: 'CLEAR',
      quantity: 2,
    });
    expect(() =>
      quoteResponseSchema.parse(after.body as unknown),
    ).not.toThrow();
    const logs = await context.db.select().from(s.aiCallLogs);
    const log = logs.find((row) => row.model === 'fake-qwen-integration');
    expect(log?.schemaValid).toBe(true);
    expect(log?.attemptNo).toBe(1);
    expect(log?.round).toBe(1);
    expect(log?.result).not.toHaveProperty('items');
    expect(response.body as object).not.toHaveProperty('rawOutput');
  });

  it('파일 없는 임시 후보를 고객이 파일을 선택한 뒤 추가할 수 있다', async () => {
    const f = await fixture({ files: 0 });
    const response = await interpret(f.token, f.quote.quoteNo).expect(200);
    const candidate = (response.body as Reply).unboundCandidates[0]!;
    expect(candidate.fields).toEqual({ materialCode: 'CLEAR', quantity: 2 });
    expect(candidate.fileRef).toBeNull();
    const fileId = randomUUID();
    const publicId = `fil_${fileId.slice(0, 18)}`;
    await context.db.insert(s.uploadedFiles).values({
      id: fileId,
      publicId,
      ownerId: f.id,
      kind: 'MODEL',
      format: 'STL',
      unit: 'MM',
      status: 'UPLOADED',
      uploadKey: `test/${fileId}`,
    });
    await request(app.getHttpServer())
      .post(`/api/v1/quotes/${f.quote.quoteNo}/items`)
      .auth(f.token, { type: 'bearer' })
      .send({ fileId: publicId, ...candidate.fields })
      .expect(201, { itemNo: 1 });
    const saved = await request(app.getHttpServer())
      .get(`/api/v1/quotes/${f.quote.quoteNo}`)
      .auth(f.token, { type: 'bearer' })
      .expect(200);
    expect((saved.body as QuoteReply).items[0]?.options).toMatchObject({
      materialCode: 'CLEAR',
      quantity: 2,
    });
  });

  it('여러 품목의 번호·파일 대응을 서버 조회값으로 제한한다', async () => {
    const f = await fixture({ files: 2 });
    const response = await interpret(f.token, f.quote.quoteNo).expect(200);
    expect((response.body as Reply).items.map((item) => item.itemNo)).toEqual([
      1, 2,
    ]);
    expect(calls[0]?.items.map((item) => item.fileRef)).toEqual(
      f.files.map((file) => file.publicId),
    );
  });
  it('성공한 분석의 mm 바운딩박스를 DB에서 조회해 모델 입력에 전달한다', async () => {
    const f = await fixture();
    const meshId = randomUUID();
    const jobId = randomUUID();
    await context.db.insert(s.meshAnalyses).values({
      id: meshId,
      analysisKey: randomUUID(),
      analyzerVersion: 'test-v1',
      settingsHash: 'a'.repeat(64),
      unit: 'MM',
      measuredTarget: 'ORIGINAL',
      repairStatus: 'NOT_NEEDED',
      bboxXMm: '12.500',
      bboxYMm: '20.000',
      bboxZMm: '30.125',
    });
    await context.db.insert(s.analysisJobs).values({
      id: jobId,
      fileId: f.files[0]!.id,
      trigger: 'UPLOAD',
      analyzerVersion: 'test-v1',
      status: 'SUCCEEDED',
      meshAnalysisId: meshId,
      queueDeadlineAt: new Date(Date.now() + 60000),
      jobDeadlineAt: new Date(Date.now() + 120000),
    });
    await context.db
      .update(s.uploadedFiles)
      .set({ currentAnalysisJobId: jobId })
      .where(eq(s.uploadedFiles.id, f.files[0]!.id));
    await interpret(f.token, f.quote.quoteNo).expect(200);
    expect(calls[0]?.items[0]?.bboxMm).toEqual({ x: 12.5, y: 20, z: 30.125 });
  });
  it('제안 이후 정책이 바뀌어 비활성화된 재질은 고객 확정 시에도 저장하지 않는다', async () => {
    const f = await fixture();
    const proposed = await interpret(f.token, f.quote.quoteNo).expect(200);
    await context.db
      .update(s.materials)
      .set({ active: false })
      .where(eq(s.materials.code, 'CLEAR'));
    try {
      const rejected = await request(app.getHttpServer())
        .patch(`/api/v1/quotes/${f.quote.quoteNo}/items/1`)
        .auth(f.token, { type: 'bearer' })
        .send((proposed.body as Reply).items[0]!.fields)
        .expect(400);
      expect(rejected.body as unknown).toMatchObject({
        error: { code: 'VALIDATION_FAILED' },
      });
    } finally {
      await context.db
        .update(s.materials)
        .set({ active: true })
        .where(eq(s.materials.code, 'CLEAR'));
    }
  });

  it('동일 견적의 중복 해석은 막고, 모델 대기 중 고객 수정은 잠금 없이 저장한다', async () => {
    const f = await fixture();
    let release: () => void = () => {};
    let started: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const began = new Promise<void>((resolve) => {
      started = resolve;
    });
    complete.mockImplementationOnce(async (input) => {
      started();
      await gate;
      return output(extract(input));
    });
    const pending = interpret(f.token, f.quote.quoteNo).then(
      (response) => response,
    );
    await began;
    try {
      await interpret(f.token, f.quote.quoteNo).expect(409);
      await request(app.getHttpServer())
        .patch(`/api/v1/quotes/${f.quote.quoteNo}/items/1`)
        .auth(f.token, { type: 'bearer' })
        .send({ materialCode: 'STD_GREY', quantity: 7 })
        .expect(200);
    } finally {
      release();
    }
    const done = await pending;
    expect(done.status).toBe(200);
    expect(done.body as Reply).toMatchObject({
      stale: true,
      manualInputRequired: true,
      items: [],
    });
    const saved = await request(app.getHttpServer())
      .get(`/api/v1/quotes/${f.quote.quoteNo}`)
      .auth(f.token, { type: 'bearer' })
      .expect(200);
    expect((saved.body as QuoteReply).items[0]?.options).toMatchObject({
      materialCode: 'STD_GREY',
      quantity: 7,
    });
  });

  it('다른 고객의 견적·파일과 작성 완료 상태를 거부한다', async () => {
    const f = await fixture();
    const other = await fixture();
    await interpret(other.token, f.quote.quoteNo).expect(404);
    await request(app.getHttpServer())
      .post(`/api/v1/quotes/${f.quote.quoteNo}/items`)
      .auth(f.token, { type: 'bearer' })
      .send({ fileId: other.files[0]!.publicId })
      .expect(404);
    await context.db
      .update(s.quotes)
      .set({ status: 'QUOTED' })
      .where(eq(s.quotes.quoteNo, f.quote.quoteNo));
    await interpret(f.token, f.quote.quoteNo).expect(409);
    await request(app.getHttpServer())
      .patch(`/api/v1/quotes/${f.quote.quoteNo}/items/1`)
      .auth(f.token, { type: 'bearer' })
      .send({ quantity: 3 })
      .expect(409);
  });

  it('모델 대기 중 계정이 비활성화되면 완료 응답·확정 저장을 거부한다', async () => {
    const f = await fixture();
    complete.mockImplementationOnce(async (input) => {
      await context.db
        .update(s.users)
        .set({ status: 'DISABLED' })
        .where(eq(s.users.id, f.id));
      return output(extract(input));
    });
    await interpret(f.token, f.quote.quoteNo).expect(401);
  });

  it('비회원 세션·CSRF 헤더를 확인하며 잘못된 Bearer는 쿠키로 우회하지 않는다', async () => {
    const id = randomUUID();
    const token = `guest-${randomUUID()}`;
    await context.db.insert(s.guestSessions).values({
      id,
      tokenHash: sha256Hex(token),
      expiresAt: new Date(Date.now() + 86400000),
    });
    const cookie = `${GUEST_COOKIE}=${token}`;
    await request(app.getHttpServer())
      .post('/api/v1/quotes')
      .set('Cookie', cookie)
      .send({})
      .expect(403);
    const created = await request(app.getHttpServer())
      .post('/api/v1/quotes')
      .set('Cookie', cookie)
      .set('X-Requested-With', 'XMLHttpRequest')
      .send({ requestText: '투명 레진 2개' })
      .expect(201);
    expect(created.headers['set-cookie']).toBeDefined();
    const quote = created.body as QuoteReply;
    await request(app.getHttpServer())
      .post(`/api/v1/quotes/${quote.quoteNo}/interpret`)
      .set('Cookie', cookie)
      .set('X-Requested-With', 'XMLHttpRequest')
      .send({ text: '투명 레진 2개' })
      .expect(200);
    await request(app.getHttpServer())
      .get(`/api/v1/quotes/${quote.quoteNo}`)
      .set('Cookie', cookie)
      .set('X-Requested-With', 'XMLHttpRequest')
      .auth('INVALID', { type: 'bearer' })
      .expect(401);
  });
  it('사양서는 읽은 것으로 기록하지 않고 미확인 검토 표시를 남기며 독점 연결을 검사한다', async () => {
    const f = await fixture();
    const id = randomUUID();
    const publicId = `fil_${id.slice(0, 18)}`;
    await context.db.insert(s.uploadedFiles).values({
      id,
      publicId,
      ownerId: f.id,
      kind: 'SPEC_DOC',
      format: 'PDF',
      unit: 'MM',
      status: 'UPLOADED',
      uploadKey: `test/${id}`,
    });
    const payload = {
      requestText: '투명 레진 2개',
      specFileId: publicId,
      items: [{ fileId: f.files[0]!.publicId }],
    };
    const created = await request(app.getHttpServer())
      .post('/api/v1/quotes')
      .auth(f.token, { type: 'bearer' })
      .send(payload)
      .expect(201);
    const quoteNo = (created.body as QuoteReply).quoteNo;
    const response = await interpret(f.token, quoteNo).expect(200);
    expect(response.body as Reply).toMatchObject({
      specUnreviewed: true,
      needsReview: true,
    });
    const [quote] = await context.db
      .select()
      .from(s.quotes)
      .where(eq(s.quotes.quoteNo, quoteNo));
    const logs = await context.db
      .select()
      .from(s.aiCallLogs)
      .where(eq(s.aiCallLogs.quoteId, quote!.id));
    expect(logs.every((log) => log.inputFileId === null)).toBe(true);
    await request(app.getHttpServer())
      .post('/api/v1/quotes')
      .auth(f.token, { type: 'bearer' })
      .send(payload)
      .expect(400);
  });
});
