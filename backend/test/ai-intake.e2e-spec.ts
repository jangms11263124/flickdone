import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { sha256Hex } from '../src/auth/auth-crypto';
import {
  IntakeProvider,
  type Extraction,
  type IntakeInput,
} from '../src/ai/intake.types';
import { GUEST_COOKIE } from '../src/ai/intake-authentication';
import { KeywordJudge } from '../src/ai/keyword-context';
import { INTERPRET_PENDING_MS } from '../src/ai/quote-intake.service';
import { SpecTranscriber } from '../src/ai/spec-transcriber';
import { SPEC_PROMPT_VERSION } from '../src/ai/spec-document';
import { SpecTextExtractor } from '../src/ai/spec-text';
import {
  interpretResponseSchema,
  quoteResponseSchema,
} from '../src/ai/quote-intake.schema';
import { configureHttp } from '../src/common/openapi';
import { DRIZZLE } from '../src/db/drizzle.module';
import * as s from '../src/db/schema';
import { importPolicy } from '../src/db/seed/import-policy';
import { policyFileSchema } from '../src/db/seed/policy-file';
import { ObjectStorage } from '../src/storage/object-storage';
import { FakeObjectStorage } from './support/fake-object-storage';
import { createLocalTestDatabase } from './support/local-test-database';
import { intakeExtraction } from './support/intake.fixture';
import { measured } from './support/quote-calculation.fixture';

type Database = Awaited<ReturnType<typeof createLocalTestDatabase>>;

let context: Database;
let app: INestApplication<App>;
let jwt: JwtService;
const complete = jest.fn<
  ReturnType<IntakeProvider['complete']>,
  Parameters<IntakeProvider['complete']>
>();
const calls: IntakeInput[] = [];
// 사양서 전사(F1-04). 기본은 모델 꺼짐 → 읽지 못함(검토)과 같다
const transcribe = jest.fn<
  ReturnType<SpecTranscriber['transcribe']>,
  Parameters<SpecTranscriber['transcribe']>
>();
// 걸린 키워드의 문맥 판정(B-01). 기본은 모델 꺼짐 → 걸린 것을 모두 남김(지금까지와 같음)
const judge = jest.fn<
  ReturnType<KeywordJudge['judge']>,
  Parameters<KeywordJudge['judge']>
>();
// 사양서 글 뽑기(2차 QA 39). 기본은 글 없음 → 파싱 못 함(지금처럼 검토)
const extractText = jest.fn<
  ReturnType<SpecTextExtractor['extract']>,
  Parameters<SpecTextExtractor['extract']>
>();
const storage = new FakeObjectStorage();
const PNG_SPEC = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 7, 7, 7]);
const output = (raw: Extraction) => ({
  rawOutput: JSON.stringify(raw),
  model: 'fake-qwen-integration',
  latencyMs: 3,
});
const extract = (input: IntakeInput): Extraction => {
  const raw = intakeExtraction();
  raw.items = input.items.map((item) => ({
    ...structuredClone(fixtureValue(raw.items[0])),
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
      storageKey: `files/${fileId}`,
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
  return { id, token, files, quote: quoteResponseSchema.parse(created.body) };
}
/** 02 새로고침처럼 견적만 다시 조회해 마지막 해석 회차 상태를 읽는다 (S15P31D110-161) */
async function detailOf(token: string, quoteNo: string) {
  const response = await request(app.getHttpServer())
    .get(`/api/v1/quotes/${quoteNo}`)
    .auth(token, { type: 'bearer' })
    .expect(200);
  return quoteResponseSchema.parse(response.body);
}
async function interpretationOf(token: string, quoteNo: string) {
  return (await detailOf(token, quoteNo)).interpretation;
}
async function interpretLogCount(quoteNo: string) {
  const [quote] = await context.db
    .select()
    .from(s.quotes)
    .where(eq(s.quotes.quoteNo, quoteNo));
  const logs = await context.db
    .select()
    .from(s.aiCallLogs)
    .where(eq(s.aiCallLogs.quoteId, quote!.id));
  return logs.length;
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
      .overrideProvider(SpecTranscriber)
      .useValue({ transcribe })
      .overrideProvider(KeywordJudge)
      .useValue({ judge })
      .overrideProvider(SpecTextExtractor)
      .useValue({ extract: extractText })
      .overrideProvider(ObjectStorage)
      .useValue(storage)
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
    storage.reset();
    transcribe.mockReset();
    transcribe.mockRejectedValue(new Error('MODEL_DISABLED'));
    judge.mockReset();
    judge.mockRejectedValue(new Error('MODEL_DISABLED'));
    extractText.mockReset();
    extractText.mockResolvedValue({
      status: 'NO_TEXT',
      format: 'PNG',
      reason: 'SPEC_NOT_TEXT_PDF',
    });
    complete.mockReset();
    complete.mockImplementation((input) => {
      calls.push(structuredClone(input));
      return Promise.resolve(output(extract(input)));
    });
  });

  it('파일 교체는 품목 번호·조건·원본 파일을 보존하고 소유권과 DRAFT를 검사한다', async () => {
    const f = await fixture({
      current: { materialCode: 'STD_GREY', quantity: 3, finishCodes: [] },
      files: 2,
    });
    const other = await fixture();
    await context.db
      .update(s.uploadedFiles)
      .set({ unit: 'INCH' })
      .where(eq(s.uploadedFiles.id, f.files[1]!.id));
    const path = `/api/v1/quotes/${f.quote.quoteNo}/items/1/file`;
    const replace = (token: string, fileId: string) =>
      request(app.getHttpServer())
        .put(path)
        .auth(token, { type: 'bearer' })
        .send({ fileId });
    await replace(other.token, other.files[0]!.publicId).expect(404);
    await replace(f.token, other.files[0]!.publicId).expect(404);
    expect(
      (await detailOf(f.token, f.quote.quoteNo)).items[0]!.file.fileId,
    ).toBe(f.files[0]!.publicId);
    const response = await replace(f.token, f.files[1]!.publicId).expect(200);
    const changed = quoteResponseSchema.parse(response.body);
    expect(changed.items.map((item) => item.itemNo)).toEqual(
      f.quote.items.map((item) => item.itemNo),
    );
    expect(changed.items[0]!.file.fileId).toBe(f.files[1]!.publicId);
    expect(changed.items[0]!.options).toEqual(f.quote.items[0]!.options);
    const [original] = await context.db
      .select()
      .from(s.uploadedFiles)
      .where(eq(s.uploadedFiles.id, f.files[0]!.id));
    expect(original!.unit).toBe('MM');
    expect(original!.deletedAt).toBeNull();
    await context.db
      .update(s.quotes)
      .set({ status: 'QUOTED' })
      .where(eq(s.quotes.quoteNo, f.quote.quoteNo));
    await replace(f.token, f.files[0]!.publicId).expect(409);
    expect(
      (await detailOf(f.token, f.quote.quoteNo)).items[0]!.file.fileId,
    ).toBe(f.files[1]!.publicId);
  });

  it('제안만 반환하고 고객 PATCH 후에만 저장·재조회되며 로그에는 보류 제안을 구조화해 저장하지 않는다', async () => {
    const f = await fixture();
    const path = `/api/v1/quotes/${f.quote.quoteNo}`;
    expect(f.quote.interpretation).toBeNull();
    expect(await interpretationOf(f.token, f.quote.quoteNo)).toBeNull();
    const response = await interpret(f.token, f.quote.quoteNo).expect(200);
    const refreshed = await detailOf(f.token, f.quote.quoteNo);
    expect(refreshed.interpretation).toEqual({
      round: 1,
      maxRounds: 2,
      questions: interpretResponseSchema.parse(response.body).questions,
      manualInputRequired: false,
      stale: false,
      // 해석 끝의 needsReview 갱신으로 판이 바뀌지 않아 재조회 값과 같다 (MR !118 리뷰 P3)
      baseVersion: refreshed.baseVersion,
      inProgress: false,
      roundLimitReached: false,
    });
    expect(interpretResponseSchema.parse(response.body).baseVersion).toBe(
      refreshed.baseVersion,
    );
    const proposal = interpretResponseSchema.parse(response.body);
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
      quoteResponseSchema.parse(before.body).items[0]?.options.materialCode,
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
    const patched = quoteResponseSchema.parse(after.body);
    expect(patched.items[0]?.options).toMatchObject({
      materialCode: 'CLEAR',
      quantity: 2,
    });
    // 고객이 해석 뒤에 옵션을 고치면 판이 달라져 FE가 낡은 질문을 알아본다
    expect(patched.interpretation?.baseVersion).toBe(refreshed.baseVersion);
    expect(patched.baseVersion).not.toBe(refreshed.baseVersion);
    const logs = await context.db.select().from(s.aiCallLogs);
    const log = logs.find((row) => row.model === 'fake-qwen-integration');
    expect(log?.schemaValid).toBe(true);
    expect(log?.attemptNo).toBe(1);
    expect(log?.round).toBe(1);
    expect(log?.result).not.toHaveProperty('items');
    expect(response.body).not.toHaveProperty('rawOutput');
  });

  it('파일 없는 임시 후보를 고객이 파일을 선택한 뒤 추가할 수 있다', async () => {
    const f = await fixture({ files: 0 });
    const response = await interpret(f.token, f.quote.quoteNo).expect(200);
    const candidate = interpretResponseSchema.parse(response.body)
      .unboundCandidates[0]!;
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
      storageKey: `files/${fileId}`,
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
    expect(
      quoteResponseSchema.parse(saved.body).items[0]?.options,
    ).toMatchObject({
      materialCode: 'CLEAR',
      quantity: 2,
    });
  });

  it('재질만 변경해 충돌하면 보류하고 유효 대안을 고객 PATCH로 적용한다', async () => {
    const f = await fixture({
      current: {
        materialCode: 'STD_GREY',
        quantity: 1,
        finishCodes: ['PAINTING'],
      },
    });
    const response = await interpret(f.token, f.quote.quoteNo).expect(200);
    const proposal = interpretResponseSchema.parse(response.body);
    expect(proposal.items[0]?.fields).toEqual({ quantity: 2 });
    const choice = proposal.conflicts
      .flatMap((conflict) => conflict.choices)
      .find(
        (choice) =>
          choice.fields.materialCode === 'CLEAR' &&
          choice.fields.finishCodes?.length === 0,
      );
    expect(choice).toBeDefined();
    await request(app.getHttpServer())
      .patch(`/api/v1/quotes/${f.quote.quoteNo}/items/1`)
      .auth(f.token, { type: 'bearer' })
      .send({ materialCode: 'CLEAR' })
      .expect(400);
    const applied = await request(app.getHttpServer())
      .patch(`/api/v1/quotes/${f.quote.quoteNo}/items/1`)
      .auth(f.token, { type: 'bearer' })
      .send(choice!.fields)
      .expect(200);
    expect(
      quoteResponseSchema.parse(applied.body).items[0]?.options,
    ).toMatchObject({
      materialCode: 'CLEAR',
      finishCodes: [],
    });
  });

  it('되물음의 질문·이번 답변·최신 고객 옵션을 다음 해석 입력으로 전달한다', async () => {
    const f = await fixture();
    complete.mockImplementationOnce((input) => {
      calls.push(structuredClone(input));
      const raw = extract(input);
      raw.items[0]!.quantity = null;
      raw.items[0]!.raw_fields.quantity = null;
      return Promise.resolve(output(raw));
    });
    const first = await interpret(f.token, f.quote.quoteNo).expect(200);
    expect(interpretResponseSchema.parse(first.body).missing).toContainEqual({
      itemNo: 1,
      field: 'quantity',
    });
    // 새로고침: 조회만으로 같은 질문·회차를 되살리고 회차·모델 호출은 늘지 않는다
    const logsBefore = await interpretLogCount(f.quote.quoteNo);
    for (let refresh = 0; refresh < 2; refresh++) {
      const restored = await interpretationOf(f.token, f.quote.quoteNo);
      expect(restored).toMatchObject({
        round: 1,
        inProgress: false,
        roundLimitReached: false,
      });
      expect(restored?.questions).toEqual(
        interpretResponseSchema.parse(first.body).questions,
      );
      expect(
        restored?.questions.some((question) => question.includes('수량')),
      ).toBe(true);
    }
    expect(await interpretLogCount(f.quote.quoteNo)).toBe(logsBefore);
    expect(complete).toHaveBeenCalledTimes(1);
    await request(app.getHttpServer())
      .patch(`/api/v1/quotes/${f.quote.quoteNo}/items/1`)
      .auth(f.token, { type: 'bearer' })
      .send({ materialCode: 'STD_GREY', quantity: 7, finishCodes: ['SANDING'] })
      .expect(200);
    complete.mockImplementationOnce((input) => {
      calls.push(structuredClone(input));
      return Promise.resolve(
        output({
          intent: 'ORDER_REQUEST',
          items: input.items.map(
            (item) =>
              intakeExtraction({
                file_ref: item.fileRef,
                material: null,
                quantity: null,
                raw_fields: {
                  material: null,
                  quantity: null,
                  finishes: null,
                  due: null,
                },
              }).items[0]!,
          ),
          issues: [],
          clarification_questions: [],
        }),
      );
    });
    const second = await interpret(
      f.token,
      f.quote.quoteNo,
      '수량은 직접 수정했습니다',
    ).expect(200);
    expect(calls[1]?.items[0]?.current).toMatchObject({
      materialCode: 'STD_GREY',
      quantity: 7,
      finishCodes: ['SANDING'],
    });
    expect(calls[1]?.history.find((entry) => entry.round === 1)).toMatchObject({
      round: 1,
      answer: '수량은 직접 수정했습니다',
    });
    expect(
      calls[1]?.history
        .find((entry) => entry.round === 1)
        ?.questions.some((question) => question.includes('수량')),
    ).toBe(true);
    expect(interpretResponseSchema.parse(second.body).missing).toEqual([]);
  });

  it('두 번 미해결이면 DRAFT를 유지하면서 needsReview를 저장하고 자동 호출을 멈춘다', async () => {
    const f = await fixture();
    complete.mockImplementation((input) =>
      Promise.resolve(
        output({
          ...extract(input),
          items: extract(input).items.map((item) => ({
            ...item,
            material: null,
            quantity: null,
            raw_fields: {
              material: null,
              quantity: null,
              finishes: null,
              due: null,
            },
          })),
        }),
      ),
    );
    const first = await interpret(f.token, f.quote.quoteNo).expect(200);
    expect(interpretResponseSchema.parse(first.body).needsReview).toBe(false);
    const second = await interpret(
      f.token,
      f.quote.quoteNo,
      '아직 모르겠습니다',
    ).expect(200);
    expect(interpretResponseSchema.parse(second.body).needsReview).toBe(true);
    const third = await interpret(f.token, f.quote.quoteNo, '모릅니다').expect(
      200,
    );
    expect(interpretResponseSchema.parse(third.body).roundLimitReached).toBe(
      true,
    );
    expect(complete).toHaveBeenCalledTimes(2);
    const saved = await request(app.getHttpServer())
      .get(`/api/v1/quotes/${f.quote.quoteNo}`)
      .auth(f.token, { type: 'bearer' })
      .expect(200);
    expect(quoteResponseSchema.parse(saved.body)).toMatchObject({
      status: 'DRAFT',
      needsReview: true,
      // 한도에 걸린 요청은 회차 기록을 남기지 않으므로 마지막 회차는 2
      interpretation: { round: 2, maxRounds: 2, roundLimitReached: true },
    });
  });

  it('재시도 실패를 회차와 구분해 기록하고 실패 2회차에 검토 표시한다', async () => {
    const f = await fixture();
    complete.mockRejectedValue(new Error('private transport detail'));
    const first = await interpret(f.token, f.quote.quoteNo).expect(200);
    expect(interpretResponseSchema.parse(first.body)).toMatchObject({
      round: 1,
      manualInputRequired: true,
      needsReview: false,
    });
    const second = await interpret(f.token, f.quote.quoteNo).expect(200);
    expect(interpretResponseSchema.parse(second.body)).toMatchObject({
      round: 2,
      manualInputRequired: true,
      needsReview: true,
    });
    const [quote] = await context.db
      .select()
      .from(s.quotes)
      .where(eq(s.quotes.quoteNo, f.quote.quoteNo));
    const logs = await context.db
      .select()
      .from(s.aiCallLogs)
      .where(eq(s.aiCallLogs.quoteId, quote!.id));
    expect(logs.map((log) => `${log.round}:${log.attemptNo}`).sort()).toEqual([
      '1:1',
      '1:2',
      '2:1',
      '2:2',
    ]);
    expect(logs.every((log) => log.schemaValid === false)).toBe(true);
    const failed = await detailOf(f.token, f.quote.quoteNo);
    expect(failed.interpretation).toEqual({
      round: 2,
      maxRounds: 2,
      questions: [],
      manualInputRequired: true,
      stale: false,
      baseVersion: failed.baseVersion,
      inProgress: false,
      roundLimitReached: true,
    });
  });

  it('정책 키워드로 검토 표시하고 입력·출력 개인정보를 가린다', async () => {
    const f = await fixture();
    complete.mockImplementation((input) => {
      const raw = extract(input);
      raw.items[0]!.raw_fields.quantity = '2개 010-1234-5678';
      raw.items[0]!.quantity = null;
      raw.clarification_questions = [
        {
          fields: ['quantity'],
          question: '수량을 010-1234-5678로 알려 주셔도 됩니다. 몇 개인가요?',
          line_refs: ['ITEM-1'],
          file_refs: [],
        },
      ];
      return Promise.resolve(output(raw));
    });
    const response = await interpret(
      f.token,
      f.quote.quoteNo,
      '의료 인증용 2개 010-1234-5678 a@example.invalid',
    ).expect(200);
    expect(interpretResponseSchema.parse(response.body).needsReview).toBe(true);
    expect(
      interpretResponseSchema.parse(response.body).flaggedKeywords,
    ).toEqual(expect.arrayContaining(['의료', '인증']));
    const [quote] = await context.db
      .select()
      .from(s.quotes)
      .where(eq(s.quotes.quoteNo, f.quote.quoteNo));
    const [log] = await context.db
      .select()
      .from(s.aiCallLogs)
      .where(eq(s.aiCallLogs.quoteId, quote!.id));
    expect(log?.inputText).not.toMatch(/010-1234|a@example/);
    expect(log?.rawOutput).not.toContain('010-1234');
    // 다시 불러온 질문도 저장된 가린 값이다
    const restored = await interpretationOf(f.token, f.quote.quoteNo);
    expect(
      restored?.questions.some((question) => question.includes('몇 개인가요')),
    ).toBe(true);
    expect(restored?.questions.join(' ')).not.toContain('010-1234');
  });

  it('여러 품목의 번호·파일 대응을 서버 조회값으로 제한한다', async () => {
    const f = await fixture({ files: 2 });
    const response = await interpret(f.token, f.quote.quoteNo).expect(200);
    expect(
      interpretResponseSchema
        .parse(response.body)
        .items.map((item) => item.itemNo),
    ).toEqual([1, 2]);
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
      fileId: fixtureValue(f.files[0]).id,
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
      .where(eq(s.uploadedFiles.id, fixtureValue(f.files[0]).id));
    await interpret(f.token, f.quote.quoteNo).expect(200);
    expect(calls[0]?.items[0]?.bboxMm).toEqual({ x: 12.5, y: 20, z: 30.125 });
  });
  it('사양서 치수가 파일 크기와 크게 달라도 비교하지 않고 검토로 보내지 않는다 (2차 QA 41)', async () => {
    const f = await fixture();
    const [file] = await context.db
      .select()
      .from(s.uploadedFiles)
      .where(eq(s.uploadedFiles.id, fixtureValue(f.files[0]).id));
    await measured(context, fixtureValue(file), {
      bboxXMm: '100.000',
      bboxYMm: '10.000',
      bboxZMm: '10.000',
    });
    const spec = await specFile(f.id);
    await request(app.getHttpServer())
      .patch(`/api/v1/quotes/${f.quote.quoteNo}`)
      .auth(f.token, { type: 'bearer' })
      .send({ specFileId: spec.publicId })
      .expect(200);
    // 41번 전이라면 다른 크기(축마다 ±10% 밖)로 운영자 확인에 갔을 값
    transcribe.mockResolvedValue({
      rawOutput: '크기 X 300mm Y 10mm Z 10mm',
      model: 'fake-vlm',
      latencyMs: 4,
    });
    const reply = interpretResponseSchema.parse(
      (await interpret(f.token, f.quote.quoteNo).expect(200)).body,
    );
    expect(reply.conflicts.filter((c) => c.field === 'dimensions')).toEqual([]);
    expect(reply.needsReview).toBe(false);
    const [quote] = await context.db
      .select()
      .from(s.quotes)
      .where(eq(s.quotes.quoteNo, f.quote.quoteNo));
    expect(quote?.needsReview).toBe(false);
    const logs = await context.db
      .select()
      .from(s.aiCallLogs)
      .where(eq(s.aiCallLogs.quoteId, quote!.id));
    const read = logs.find(
      (log) =>
        log.kind === 'SPEC_READ' && log.promptVersion === SPEC_PROMPT_VERSION,
    );
    expect(JSON.stringify(read?.result)).not.toContain('dimensions');
    expect(
      logs.some((log) =>
        JSON.stringify(log.result).includes('specDimensionMismatch'),
      ),
    ).toBe(false);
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
        .send(interpretResponseSchema.parse(proposed.body).items[0]!.fields)
        .expect(400);
      expect(rejected.body).toMatchObject({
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
      expect(await interpretationOf(f.token, f.quote.quoteNo)).toMatchObject({
        round: 1,
        questions: [],
        manualInputRequired: false,
        baseVersion: null,
        inProgress: true,
      });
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
    expect(interpretResponseSchema.parse(done.body)).toMatchObject({
      stale: true,
      manualInputRequired: true,
      items: [],
    });
    const saved = await request(app.getHttpServer())
      .get(`/api/v1/quotes/${f.quote.quoteNo}`)
      .auth(f.token, { type: 'bearer' })
      .expect(200);
    expect(
      quoteResponseSchema.parse(saved.body).items[0]?.options,
    ).toMatchObject({
      materialCode: 'STD_GREY',
      quantity: 7,
    });
    expect(quoteResponseSchema.parse(saved.body).interpretation).toMatchObject({
      round: 1,
      stale: true,
      manualInputRequired: true,
      inProgress: false,
    });
  });

  it('진행 중 판정 시간을 넘긴 회차는 다음 해석이 포기로 닫고, 늦게 끝난 첫 결과는 그 기록을 덮지 않는다 (MR !148 P3)', async () => {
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
    const first = interpret(f.token, f.quote.quoteNo).then((r) => r);
    await began;
    const [quote] = await context.db
      .select()
      .from(s.quotes)
      .where(eq(s.quotes.quoteNo, f.quote.quoteNo));
    let second;
    try {
      // 판정 시간 안에서는 다시 해석할 수 없다
      await interpret(f.token, f.quote.quoteNo).expect(409);
      // 첫 회차가 판정 시간보다 오래 걸린 상황
      await context.db
        .update(s.aiCallLogs)
        .set({ createdAt: new Date(Date.now() - INTERPRET_PENDING_MS - 60000) })
        .where(eq(s.aiCallLogs.quoteId, quote!.id));
      expect(await interpretationOf(f.token, f.quote.quoteNo)).toMatchObject({
        round: 1,
        inProgress: false,
        manualInputRequired: true,
      });
      second = await interpret(f.token, f.quote.quoteNo).expect(200);
    } finally {
      release();
    }
    expect(interpretResponseSchema.parse(second.body).round).toBe(2);
    const late = await first;
    expect(late.status).toBe(200);
    expect(interpretResponseSchema.parse(late.body)).toMatchObject({
      round: 1,
      stale: true,
      manualInputRequired: true,
      items: [],
    });
    const logs = await context.db
      .select()
      .from(s.aiCallLogs)
      .where(eq(s.aiCallLogs.quoteId, quote!.id));
    expect(
      logs
        .map((log) => `${log.round}:${log.attemptNo}:${log.error ?? 'OK'}`)
        .sort(),
    ).toEqual(['1:1:ABANDONED', '2:1:OK']);
    expect(complete).toHaveBeenCalledTimes(2);
    expect(await interpretationOf(f.token, f.quote.quoteNo)).toMatchObject({
      round: 2,
      inProgress: false,
    });
  });

  it('다른 고객의 견적·파일과 작성 완료 상태를 거부한다', async () => {
    const f = await fixture();
    const other = await fixture();
    await interpret(other.token, f.quote.quoteNo).expect(404);
    await request(app.getHttpServer())
      .post(`/api/v1/quotes/${f.quote.quoteNo}/items`)
      .auth(f.token, { type: 'bearer' })
      .send({ fileId: fixtureValue(other.files[0]).publicId })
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
      lastSeenAt: new Date(Date.now() - 120000),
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
    const quote = quoteResponseSchema.parse(created.body);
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
  it('비회원 해석이 모델을 기다리는 동안 견적을 가져오면 그 해석은 포기로 닫히고 회원은 바로 다시 해석한다', async () => {
    const member = await fixture({ files: 0 });
    const token = `guest-${randomUUID()}`;
    await context.db.insert(s.guestSessions).values({
      id: randomUUID(),
      tokenHash: sha256Hex(token),
      expiresAt: new Date(Date.now() + 86400000),
    });
    const cookie = `${GUEST_COOKIE}=${token}`;
    const guest = (path: string, body: object) =>
      request(app.getHttpServer())
        .post(path)
        .set('Cookie', cookie)
        .set('X-Requested-With', 'XMLHttpRequest')
        .send(body);
    const created = await guest('/api/v1/quotes', {
      requestText: '투명 레진 2개',
    }).expect(201);
    const { quoteNo } = quoteResponseSchema.parse(created.body);
    let modelStarted!: () => void;
    let releaseModel!: () => void;
    const started = new Promise<void>((done) => (modelStarted = done));
    const reply = new Promise<void>((done) => (releaseModel = done));
    complete.mockImplementationOnce(async (input) => {
      modelStarted();
      await reply;
      return output(extract(input));
    });
    const late = guest(`/api/v1/quotes/${quoteNo}/interpret`, {
      text: '투명 레진 2개',
    }).then((res) => res);
    await started;
    await request(app.getHttpServer())
      .post('/api/v1/guest-session/claim')
      .auth(member.token, { type: 'bearer' })
      .set('Cookie', cookie)
      .send({ quoteNo })
      .expect(200);
    releaseModel();

    // 세션이 닫혀 늦게 온 비회원 결과는 저장하지 않는다
    const response = await late;
    expect(response.status).toBe(401);
    expect(response.body).toMatchObject({
      error: { code: 'GUEST_SESSION_REQUIRED' },
    });
    const [quote] = await context.db
      .select()
      .from(s.quotes)
      .where(eq(s.quotes.quoteNo, quoteNo));
    expect(quote!.customerId).toBe(member.id);
    const logs = await context.db
      .select()
      .from(s.aiCallLogs)
      .where(eq(s.aiCallLogs.quoteId, quote!.id));
    expect(logs.map((log) => [log.round, log.error])).toEqual([
      [1, 'ABANDONED'],
    ]);
    // 포기한 회차도 1회로 세고, 결과가 없으니 직접 입력 상태로 되살린다
    expect(await interpretationOf(member.token, quoteNo)).toEqual({
      round: 1,
      maxRounds: 2,
      questions: [],
      manualInputRequired: true,
      stale: false,
      baseVersion: null,
      inProgress: false,
      roundLimitReached: false,
    });
    // 5분 기다리지 않고 바로 다음 회차로 해석한다
    const retry = await interpret(member.token, quoteNo).expect(200);
    expect(interpretResponseSchema.parse(retry.body).round).toBe(2);
  });
  it('사양서를 읽지 못하면 미확인 검토 표시를 남기고 해석 회차에는 사양서를 넘긴 것으로 기록하지 않으며 독점 연결을 검사한다', async () => {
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
      storageKey: `files/${id}`,
    });
    const payload = {
      requestText: '투명 레진 2개',
      specFileId: publicId,
      items: [{ fileId: fixtureValue(f.files[0]).publicId }],
    };
    const created = await request(app.getHttpServer())
      .post('/api/v1/quotes')
      .auth(f.token, { type: 'bearer' })
      .send(payload)
      .expect(201);
    const quoteNo = quoteResponseSchema.parse(created.body).quoteNo;
    const response = await interpret(f.token, quoteNo).expect(200);
    expect(interpretResponseSchema.parse(response.body)).toMatchObject({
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
    // 저장소에 원본이 없어 읽기 전에 실패: 실패 기록만 남기고 해석에는 글만 넘겼다
    expect(
      logs
        .filter((log) => log.kind === 'INTERPRET')
        .every((log) => log.inputFileId === null),
    ).toBe(true);
    const reads = logs.filter((log) => log.kind === 'SPEC_READ');
    expect(reads.length).toBeGreaterThan(0);
    expect(
      reads.every((log) => !log.schemaValid && log.inputFileId === id),
    ).toBe(true);
    expect(transcribe).not.toHaveBeenCalled();
    await request(app.getHttpServer())
      .post('/api/v1/quotes')
      .auth(f.token, { type: 'bearer' })
      .send(payload)
      .expect(400);
  });

  /** 저장소에 원본을 둔 사양서 파일 (PNG는 변환 없이 1쪽) */
  async function specFile(ownerId: string, bytes = PNG_SPEC) {
    const id = randomUUID();
    const publicId = `fil_${id.slice(0, 18)}`;
    const storageKey = `files/${id}.png`;
    await context.db.insert(s.uploadedFiles).values({
      id,
      publicId,
      ownerId,
      kind: 'SPEC_DOC',
      format: 'PNG',
      unit: 'MM',
      status: 'UPLOADED',
      uploadKey: `test/${id}`,
      storageKey,
      originalName: '사양서.png',
      sizeBytes: bytes.length,
    });
    storage.put(storageKey, bytes.length, 'image/png', bytes);
    return { id, publicId };
  }

  it.each([
    ['용도: 의료 기기', '의료', 'KEYWORD'],
    ['용도: 총기 부품', '총기', 'PROHIBITED_KEYWORD'],
  ])(
    '사양서에만 있는 %s도 해석과 최종 견적에서 검토한다',
    async (text, keyword, reason) => {
      const f = await fixture({
        current: { materialCode: 'CLEAR', quantity: 2, finishCodes: [] },
      });
      const spec = await specFile(f.id);
      await request(app.getHttpServer())
        .patch(`/api/v1/quotes/${f.quote.quoteNo}`)
        .auth(f.token, { type: 'bearer' })
        .send({ specFileId: spec.publicId })
        .expect(200);
      transcribe.mockResolvedValue({
        rawOutput: text,
        model: 'fake-vlm',
        latencyMs: 1,
      });
      const reply = interpretResponseSchema.parse(
        (
          await interpret(
            f.token,
            f.quote.quoteNo,
            '사양서대로 해 주세요',
          ).expect(200)
        ).body,
      );
      expect(reply.flaggedKeywords).toContain(keyword);
      expect(reply.needsReview).toBe(true);
      expect(reply.specUnreviewed).toBe(false);
      expect(reply.manualInputRequired).toBe(false);
      const [file] = await context.db
        .select()
        .from(s.uploadedFiles)
        .where(eq(s.uploadedFiles.id, f.files[0]!.id));
      if (!file) throw new Error('시험 파일 누락');
      const modelKey = `files/${file.id}.stl`;
      await context.db
        .update(s.uploadedFiles)
        .set({ storageKey: modelKey, sizeBytes: 84 })
        .where(eq(s.uploadedFiles.id, file.id));
      storage.put(modelKey, 84, 'model/stl', Buffer.alloc(84));
      await measured(context, file);
      const response = await request(app.getHttpServer())
        .post(`/api/v1/quotes/${f.quote.quoteNo}/finalize`)
        .auth(f.token, { type: 'bearer' })
        .send({ acceptReview: true })
        .expect(201);
      expect(response.body).toMatchObject({ status: 'IN_REVIEW' });
      const [quote] = await context.db
        .select()
        .from(s.quotes)
        .where(eq(s.quotes.quoteNo, f.quote.quoteNo));
      const [task] = await context.db
        .select()
        .from(s.reviewTasks)
        .where(eq(s.reviewTasks.quoteId, quote!.id));
      expect(task?.reasons).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: reason })]),
      );
    },
  );

  /** 사양서 전용 파싱(2차 QA 39)이 읽을 글자 PDF 쪽 글을 정한다 */
  const specText = (...pages: string[]) =>
    extractText.mockResolvedValue({ status: 'TEXT', format: 'PDF', pages });
  async function modelFile(ownerId: string, originalName: string) {
    const id = randomUUID();
    const publicId = `fil_${id.slice(0, 18)}`;
    await context.db.insert(s.uploadedFiles).values({
      id,
      publicId,
      ownerId,
      kind: 'MODEL',
      format: 'STL',
      unit: 'MM',
      status: 'UPLOADED',
      uploadKey: `test/${id}`,
      storageKey: `files/${id}`,
      originalName,
    });
    return { id, publicId };
  }
  const attachSpec = async (token: string, quoteNo: string, specId: string) =>
    quoteResponseSchema.parse(
      (
        await request(app.getHttpServer())
          .patch(`/api/v1/quotes/${quoteNo}`)
          .auth(token, { type: 'bearer' })
          .send({ specFileId: specId })
          .expect(200)
      ).body,
    );

  it('글자 PDF 사양서를 붙이면 파일 이름별로 조건 · 희망 수령일을 덮어쓰고, 뒤에 넣은 품목 · 바꾼 파일에도 그 이름의 값을 넣는다 (2차 QA 39)', async () => {
    const f = await fixture({
      files: 2,
      current: { materialCode: 'STD_WHITE', quantity: 1, finishCodes: [] },
    });
    specText(
      '희망 수령일: 2099-12-01\n' +
        '파일명 재질 수량 고정밀 후처리\n' +
        'case-0.stl 투명 12 아니요 투명 코팅\n' +
        'case-1.stl 스탠다드 그레이 3 예 도색\n' +
        'later.stl 터프(Tough) 40 아니요 없음\n' +
        'swap.stl 화이트 7 아니요 연마',
    );
    const spec = await specFile(f.id);
    const reply = await attachSpec(f.token, f.quote.quoteNo, spec.publicId);
    expect(reply.requestedDueDate).toBe('2099-12-01');
    expect(reply.items.map((item) => item.options)).toEqual([
      {
        materialCode: 'CLEAR',
        quantity: 12,
        finishCodes: ['CLEAR_COAT'],
        layerHeightMm: null,
      },
      {
        materialCode: 'STD_GREY',
        quantity: 3,
        finishCodes: ['PAINTING'],
        layerHeightMm: 0.05,
      },
    ]);
    expect(reply.specFile).toMatchObject({
      // 사양서는 운영자 확인 사유가 아니다(늘 true). later.stl · swap.stl 행에 맞는 품목이 아직 없어 다 맞추지는 못했다
      interpreted: true,
      parsed: {
        status: 'PARSED',
        fields: [
          'materialCode',
          'layerHeightMm',
          'quantity',
          'finishCodes',
          'requestedDueDate',
        ],
        complete: false,
      },
    });
    expect(reply.needsReview).toBe(false);
    // 고객이 바꾼 값은 그 뒤에 다시 덮지 않는다
    await request(app.getHttpServer())
      .patch(`/api/v1/quotes/${f.quote.quoteNo}/items/1`)
      .auth(f.token, { type: 'bearer' })
      .send({ quantity: 20 })
      .expect(200);
    // 사양서가 붙은 뒤 넣은 품목에는 그 파일 이름의 값만 넣는다
    const later = await modelFile(f.id, 'later.stl');
    await request(app.getHttpServer())
      .post(`/api/v1/quotes/${f.quote.quoteNo}/items`)
      .auth(f.token, { type: 'bearer' })
      .send({ fileId: later.publicId })
      .expect(201);
    const detail = await detailOf(f.token, f.quote.quoteNo);
    expect(
      detail.items.map((item) => [
        item.itemNo,
        item.options.materialCode,
        item.options.quantity,
      ]),
    ).toEqual([
      [1, 'CLEAR', 20],
      [2, 'STD_GREY', 3],
      [3, 'TOUGH_2000', 40],
    ]);
    // 파일을 바꾸면 바꾼 파일 이름의 값을 넣는다
    const swapped = await modelFile(f.id, 'swap.stl');
    const replaced = quoteResponseSchema.parse(
      (
        await request(app.getHttpServer())
          .put(`/api/v1/quotes/${f.quote.quoteNo}/items/1/file`)
          .auth(f.token, { type: 'bearer' })
          .send({ fileId: swapped.publicId })
          .expect(200)
      ).body,
    );
    expect(replaced.items[0]?.options).toEqual({
      materialCode: 'STD_WHITE',
      quantity: 7,
      finishCodes: ['SANDING'],
      layerHeightMm: null,
    });
    const [quote] = await context.db
      .select()
      .from(s.quotes)
      .where(eq(s.quotes.quoteNo, f.quote.quoteNo));
    const logs = await context.db
      .select()
      .from(s.aiCallLogs)
      .where(eq(s.aiCallLogs.quoteId, quote!.id));
    // LLM은 부르지 않았고, 파싱 기록은 규칙(rules)으로 하나만 남았다
    expect(complete).not.toHaveBeenCalled();
    expect(transcribe).not.toHaveBeenCalled();
    expect(
      logs.filter((log) => log.kind === 'SPEC_READ').map((log) => log.model),
    ).toEqual(['rules']);
  });

  it('글을 얻지 못한 사양서(이미지 · 스캔 PDF)는 조건을 바꾸지 않고, 운영자 확인 사유도 아니다', async () => {
    const f = await fixture({
      current: { materialCode: 'STD_WHITE', quantity: 1, finishCodes: [] },
    });
    const spec = await specFile(f.id);
    const reply = await attachSpec(f.token, f.quote.quoteNo, spec.publicId);
    expect(reply.items[0]?.options).toMatchObject({
      materialCode: 'STD_WHITE',
      quantity: 1,
    });
    expect(reply.specFile).toMatchObject({
      interpreted: true,
      parsed: { status: 'UNREADABLE', fields: [], complete: false },
    });
    expect(reply.needsReview).toBe(false);
  });

  it.each([['재질: 투명\n수량: 2\n용도: 의료 기기'], ['재질: 투명\n수량: 2']])(
    '사양서 글은 키워드 검사를 하지 않아, 사양서 때문에 운영자 확인으로 가지 않는다 (11/14 결정): %j',
    async (text) => {
      const f = await fixture({
        current: { materialCode: 'STD_WHITE', quantity: 1, finishCodes: [] },
      });
      specText(text);
      const spec = await specFile(f.id);
      const attached = await attachSpec(
        f.token,
        f.quote.quoteNo,
        spec.publicId,
      );
      expect(attached.items[0]?.options).toMatchObject({
        materialCode: 'CLEAR',
        quantity: 2,
      });
      expect(attached.specFile?.interpreted).toBe(true);
      expect(attached.needsReview).toBe(false);
      const [file] = await context.db
        .select()
        .from(s.uploadedFiles)
        .where(eq(s.uploadedFiles.id, f.files[0]!.id));
      if (!file) throw new Error('시험 파일 누락');
      const modelKey = `files/${file.id}.stl`;
      await context.db
        .update(s.uploadedFiles)
        .set({ storageKey: modelKey, sizeBytes: 84 })
        .where(eq(s.uploadedFiles.id, file.id));
      storage.put(modelKey, 84, 'model/stl', Buffer.alloc(84));
      await measured(context, file);
      await request(app.getHttpServer())
        .post(`/api/v1/quotes/${f.quote.quoteNo}/finalize`)
        .auth(f.token, { type: 'bearer' })
        .send({ acceptReview: true })
        .expect(201);
      const [quote] = await context.db
        .select()
        .from(s.quotes)
        .where(eq(s.quotes.quoteNo, f.quote.quoteNo));
      const tasks = await context.db
        .select()
        .from(s.reviewTasks)
        .where(eq(s.reviewTasks.quoteId, quote!.id));
      const codes = tasks.flatMap((task) =>
        (task.reasons as { code: string }[]).map((reason) => reason.code),
      );
      expect(codes).not.toContain('KEYWORD');
      expect(codes).not.toContain('PROHIBITED_KEYWORD');
    },
  );

  it.each([
    [false, [], false],
    [true, ['식품'], true],
  ])(
    '"장식품"의 식품은 문맥 판정(relevant %s)대로 해석·최종 견적에서 검토한다 (B-01)',
    async (relevant, flagged, review) => {
      judge.mockImplementation((questions) =>
        Promise.resolve({
          rawOutput: JSON.stringify({
            checks: questions.map((q) => ({
              id: q.id,
              relevant,
              reason_ko: relevant ? '식품 용도' : "'장식품'의 일부",
            })),
          }),
          model: 'fake-judge',
          latencyMs: 1,
        }),
      );
      const f = await fixture({
        current: { materialCode: 'CLEAR', quantity: 2, finishCodes: [] },
      });
      const reply = interpretResponseSchema.parse(
        (
          await interpret(
            f.token,
            f.quote.quoteNo,
            '책상에 둘 장식품이에요',
          ).expect(200)
        ).body,
      );
      expect(judge).toHaveBeenCalledTimes(1);
      expect(judge.mock.calls[0]![0]).toEqual([
        expect.objectContaining({ keyword: '식품', kind: 'CAUTION' }),
      ]);
      expect(reply.flaggedKeywords).toEqual(flagged);
      expect(reply.needsReview).toBe(review);
      const [quote] = await context.db
        .select()
        .from(s.quotes)
        .where(eq(s.quotes.quoteNo, f.quote.quoteNo));
      const [log] = await context.db
        .select()
        .from(s.aiCallLogs)
        .where(eq(s.aiCallLogs.quoteId, quote!.id));
      expect(log?.result).toMatchObject({
        flaggedKeywords: flagged,
        keywordChecks: [expect.objectContaining({ keyword: '식품', relevant })],
        keywordJudge: { status: 'JUDGED', model: 'fake-judge' },
      });
      // 모델 질문이 고객 낱말을 따라 쓴 경우: 해석 기록(JSON) 안의 앞뒤 글은 판정한 곳과 다르다
      // (MR !331 리뷰 P3). 고객 글에서 풀렸으면 견적 받기에서도 풀려야 한다
      await context.db
        .update(s.aiCallLogs)
        .set({
          result: { ...log!.result, questions: ['장식품의 크기를 알려주세요'] },
        })
        .where(eq(s.aiCallLogs.id, log!.id));
      const [file] = await context.db
        .select()
        .from(s.uploadedFiles)
        .where(eq(s.uploadedFiles.id, f.files[0]!.id));
      if (!file) throw new Error('시험 파일 누락');
      const modelKey = `files/${file.id}.stl`;
      await context.db
        .update(s.uploadedFiles)
        .set({ storageKey: modelKey, sizeBytes: 84 })
        .where(eq(s.uploadedFiles.id, file.id));
      storage.put(modelKey, 84, 'model/stl', Buffer.alloc(84));
      await measured(context, file);
      await request(app.getHttpServer())
        .post(`/api/v1/quotes/${f.quote.quoteNo}/finalize`)
        .auth(f.token, { type: 'bearer' })
        .send({ acceptReview: true })
        .expect(201);
      // 견적 받기는 Qwen을 다시 부르지 않고 해석 기록의 판정을 읽는다
      expect(judge).toHaveBeenCalledTimes(1);
      const [task] = await context.db
        .select()
        .from(s.reviewTasks)
        .where(eq(s.reviewTasks.quoteId, quote!.id));
      const reasons = (task?.reasons ?? []) as { code: string }[];
      expect(reasons.some((r) => r.code === 'KEYWORD')).toBe(review);
    },
  );

  it('고객 글의 "장식품"이 풀려도 사양서에서 "그 뜻 맞음"인 식품은 최종 견적에서 검토한다 (MR !331 리뷰 P3 후속)', async () => {
    // 장식품의 식품은 아님, 사양서의 식품은 맞음
    judge.mockImplementation((questions) =>
      Promise.resolve({
        rawOutput: JSON.stringify({
          checks: questions.map((q) => ({
            id: q.id,
            relevant: !q.snippet.includes('장식품'),
            reason_ko: '판정',
          })),
        }),
        model: 'fake-judge',
        latencyMs: 1,
      }),
    );
    const f = await fixture({
      current: { materialCode: 'CLEAR', quantity: 2, finishCodes: [] },
    });
    const spec = await specFile(f.id);
    await request(app.getHttpServer())
      .patch(`/api/v1/quotes/${f.quote.quoteNo}`)
      .auth(f.token, { type: 'bearer' })
      .send({ specFileId: spec.publicId })
      .expect(200);
    transcribe.mockResolvedValue({
      rawOutput: '용도: 식품과 직접 닿는 용기로 사용합니다',
      model: 'fake-vlm',
      latencyMs: 1,
    });
    const reply = interpretResponseSchema.parse(
      (
        await interpret(
          f.token,
          f.quote.quoteNo,
          '책상에 놓을 작은 장식품이에요',
        ).expect(200)
      ).body,
    );
    expect(reply.specUnreviewed).toBe(false);
    expect(judge).toHaveBeenCalledTimes(1);
    expect(judge.mock.calls[0]![0]).toHaveLength(2);
    // 해석 회차는 사양서의 식품을 남긴다(정상). 구멍은 견적 받기에 있었다
    expect(reply.flaggedKeywords).toEqual(['식품']);
    const [file] = await context.db
      .select()
      .from(s.uploadedFiles)
      .where(eq(s.uploadedFiles.id, f.files[0]!.id));
    if (!file) throw new Error('시험 파일 누락');
    const modelKey = `files/${file.id}.stl`;
    await context.db
      .update(s.uploadedFiles)
      .set({ storageKey: modelKey, sizeBytes: 84 })
      .where(eq(s.uploadedFiles.id, file.id));
    storage.put(modelKey, 84, 'model/stl', Buffer.alloc(84));
    await measured(context, file);
    await request(app.getHttpServer())
      .post(`/api/v1/quotes/${f.quote.quoteNo}/finalize`)
      .auth(f.token, { type: 'bearer' })
      .send({ acceptReview: true })
      .expect(201);
    const [quote] = await context.db
      .select()
      .from(s.quotes)
      .where(eq(s.quotes.quoteNo, f.quote.quoteNo));
    const [task] = await context.db
      .select()
      .from(s.reviewTasks)
      .where(eq(s.reviewTasks.quoteId, quote!.id));
    // needsReview로 AI_UNRESOLVED는 붙을 수 있다. 사유 KEYWORD가 있는지를 본다
    const reasons = (task?.reasons ?? []) as { code: string }[];
    expect(reasons.map((r) => r.code)).toContain('KEYWORD');
  });

  it('DB 크기가 상한을 넘으면 저장소를 다운로드하지 않는다', async () => {
    const f = await fixture();
    const spec = await specFile(f.id);
    await context.db
      .update(s.uploadedFiles)
      .set({ sizeBytes: 60 * 1024 * 1024 })
      .where(eq(s.uploadedFiles.id, spec.id));
    await request(app.getHttpServer())
      .patch(`/api/v1/quotes/${f.quote.quoteNo}`)
      .auth(f.token, { type: 'bearer' })
      .send({ specFileId: spec.publicId })
      .expect(200);
    const read = jest.spyOn(storage, 'read');
    try {
      const reply = interpretResponseSchema.parse(
        (await interpret(f.token, f.quote.quoteNo).expect(200)).body,
      );
      expect(reply.specUnreviewed).toBe(true);
      expect(read).not.toHaveBeenCalled();
      expect(transcribe).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
    }
  });

  it('사양서를 읽어 해석에 넘기고 사양서에만 있는 근거에 쪽 번호를 붙이며 다음 회차에는 다시 읽지 않는다', async () => {
    const f = await fixture();
    const spec = await specFile(f.id);
    await request(app.getHttpServer())
      .patch(`/api/v1/quotes/${f.quote.quoteNo}`)
      .auth(f.token, { type: 'bearer' })
      .send({ specFileId: spec.publicId })
      .expect(200);
    transcribe.mockResolvedValue({
      rawOutput: '재질: 투명 레진\n수량: 3개\n담당 연락처 010-1234-5678',
      model: 'fake-vlm',
      latencyMs: 4,
    });
    complete.mockImplementation((input) => {
      calls.push(structuredClone(input));
      const raw = extract(input);
      raw.items[0]!.quantity = 3;
      raw.items[0]!.raw_fields.quantity = '수량: 3개';
      return Promise.resolve(output(raw));
    });
    const first = interpretResponseSchema.parse(
      (
        await interpret(
          f.token,
          f.quote.quoteNo,
          '사양서대로 해 주세요',
        ).expect(200)
      ).body,
    );
    expect(first.specUnreviewed).toBe(false);
    expect(first.items[0]?.fields.quantity).toBe(3);
    // 고객 글에 있는 근거(투명 레진)는 쪽 번호 없이, 사양서에만 있는 근거는 쪽 번호와 함께
    expect(first.items[0]?.evidence).toMatchObject({
      materialCode: { quote: '투명 레진' },
      quantity: { quote: '수량: 3개', page: 1 },
    });
    expect(first.items[0]?.evidence.materialCode?.page).toBeUndefined();
    // 모델에는 연락처를 가린 사양서 글만 넘긴다
    expect(calls[0]?.specPages).toEqual([
      {
        page: 1,
        text: '재질: 투명 레진\n수량: 3개\n담당 연락처 [PHONE]',
      },
    ]);
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(transcribe.mock.calls[0]![0]).toEqual([
      {
        page: 1,
        dataUrl: 'data:image/png;base64,' + PNG_SPEC.toString('base64'),
      },
    ]);
    await interpret(f.token, f.quote.quoteNo, '네 맞아요').expect(200);
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(calls[1]?.specPages?.[0]?.page).toBe(1);
    const [quote] = await context.db
      .select()
      .from(s.quotes)
      .where(eq(s.quotes.quoteNo, f.quote.quoteNo));
    const logs = await context.db
      .select()
      .from(s.aiCallLogs)
      .where(eq(s.aiCallLogs.quoteId, quote!.id));
    // 붙일 때의 전용 파싱 기록(spec-parse-v1)은 빼고 VLM 전사만 센다
    const reads = logs.filter(
      (log) =>
        log.kind === 'SPEC_READ' && log.promptVersion === SPEC_PROMPT_VERSION,
    );
    expect(reads).toHaveLength(1);
    expect(reads[0]).toMatchObject({
      inputFileId: spec.id,
      schemaValid: true,
      model: 'fake-vlm',
      promptVersion: SPEC_PROMPT_VERSION,
    });
    expect(JSON.stringify(reads[0]!.result)).not.toContain('010-1234');
    expect(reads[0]!.inputText).not.toContain('base64');
    expect(
      logs
        .filter((log) => log.kind === 'INTERPRET')
        .every((log) => log.inputFileId === spec.id),
    ).toBe(true);
  });

  it('전사가 쪽 구분과 맞지 않으면 한 번 다시 시도하고, 그래도 안 되면 읽지 못함으로 검토한다', async () => {
    const f = await fixture();
    const spec = await specFile(f.id);
    await request(app.getHttpServer())
      .patch(`/api/v1/quotes/${f.quote.quoteNo}`)
      .auth(f.token, { type: 'bearer' })
      .send({ specFileId: spec.publicId })
      .expect(200);
    transcribe.mockResolvedValue({
      rawOutput: '===PAGE_2===\n엉뚱한 쪽',
      model: 'fake-vlm',
      latencyMs: 4,
    });
    const reply = interpretResponseSchema.parse(
      (await interpret(f.token, f.quote.quoteNo).expect(200)).body,
    );
    expect(reply).toMatchObject({ specUnreviewed: true, needsReview: true });
    expect(transcribe).toHaveBeenCalledTimes(2);
    expect(transcribe.mock.calls[1]![1][0]).toContain('===PAGE_n===');
    expect(calls[0]?.specPages).toBeUndefined();
  });

  it('PATCH로 사양서를 바꾸거나 빼면 이전 사양서는 삭제 처리하고 다른 견적의 사양서·3D 파일은 받지 않는다', async () => {
    const f = await fixture();
    const other = await fixture();
    const path = `/api/v1/quotes/${f.quote.quoteNo}`;
    const first = await specFile(f.id);
    const second = await specFile(f.id);
    const patch = (body: Record<string, unknown>, token = f.token) =>
      request(app.getHttpServer())
        .patch(path)
        .auth(token, { type: 'bearer' })
        .send(body);
    const quoteRow = async () =>
      (
        await context.db
          .select()
          .from(s.quotes)
          .where(eq(s.quotes.quoteNo, f.quote.quoteNo))
      )[0]!;
    const fileRow = async (id: string) =>
      (
        await context.db
          .select()
          .from(s.uploadedFiles)
          .where(eq(s.uploadedFiles.id, id))
      )[0]!;
    await patch({ specFileId: first.publicId }).expect(200);
    expect((await quoteRow()).specFileId).toBe(first.id);
    // 같은 사양서를 다시 보내면 그대로
    await patch({ specFileId: first.publicId }).expect(200);
    expect((await fileRow(first.id)).deletedAt).toBeNull();
    await patch({ specFileId: second.publicId }).expect(200);
    expect((await quoteRow()).specFileId).toBe(second.id);
    expect((await fileRow(first.id)).deletedAt).not.toBeNull();
    // 삭제된 이전 사양서는 다시 붙일 수 없다
    await patch({ specFileId: first.publicId }).expect(410);
    // 3D 파일·남의 견적에 붙은 사양서는 받지 않는다
    await patch({ specFileId: fixtureValue(f.files[0]).publicId }).expect(400);
    const used = await specFile(other.id);
    await patch({ specFileId: used.publicId }, other.token).expect(404);
    await request(app.getHttpServer())
      .patch(`/api/v1/quotes/${other.quote.quoteNo}`)
      .auth(other.token, { type: 'bearer' })
      .send({ specFileId: used.publicId })
      .expect(200);
    const third = await fixture();
    const thirdSpec = await specFile(third.id);
    await request(app.getHttpServer())
      .patch(`/api/v1/quotes/${third.quote.quoteNo}`)
      .auth(third.token, { type: 'bearer' })
      .send({ specFileId: thirdSpec.publicId })
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/v1/quotes')
      .auth(third.token, { type: 'bearer' })
      .send({ specFileId: thirdSpec.publicId, items: [] })
      .expect(400);
    // 같은 주인의 다른 견적에도 PATCH로 붙일 수 없다(사양서는 견적 1건 전용)
    const another = quoteResponseSchema.parse(
      (
        await request(app.getHttpServer())
          .post('/api/v1/quotes')
          .auth(third.token, { type: 'bearer' })
          .send({ items: [] })
          .expect(201)
      ).body,
    );
    await request(app.getHttpServer())
      .patch(`/api/v1/quotes/${another.quoteNo}`)
      .auth(third.token, { type: 'bearer' })
      .send({ specFileId: thirdSpec.publicId })
      .expect(400);
    await patch({ specFileId: null }).expect(200);
    expect((await quoteRow()).specFileId).toBeNull();
    expect((await fileRow(second.id)).deletedAt).not.toBeNull();
    // 본문 오류는 지금처럼 400
    await patch({ specFileId: 3 }).expect(400);
  });

  describe('정의서와 다르던 접수 동작 (S15P31D110-282)', () => {
    const dailyCount = async (key: string) => {
      const [row] = await context.db
        .select({ count: s.rateLimitCounters.count })
        .from(s.rateLimitCounters)
        .where(eq(s.rateLimitCounters.counterKey, key));
      return row?.count ?? 0;
    };
    const guest = async () => {
      const token = `guest-${randomUUID()}`;
      await context.db.insert(s.guestSessions).values({
        id: randomUUID(),
        tokenHash: sha256Hex(token),
        lastSeenAt: new Date(),
        expiresAt: new Date(Date.now() + 86400000),
      });
      return (body: object) =>
        request(app.getHttpServer())
          .post('/api/v1/quotes')
          .set('Cookie', `${GUEST_COOKIE}=${token}`)
          .set('X-Requested-With', 'XMLHttpRequest')
          .send(body);
    };

    it('견적 생성 하루 한도는 만들어진 견적만 센다', async () => {
      const f = await fixture();
      const key = `quote-create:USER:${f.id}`;
      expect(await dailyCount(key)).toBe(1);
      await request(app.getHttpServer())
        .post('/api/v1/quotes')
        .auth(f.token, { type: 'bearer' })
        .send({ items: [{ fileId: 'fil_missing' }] })
        .expect(404);
      expect(await dailyCount(key)).toBe(1);
    });

    it('비회원은 세션을 바꿔도 같은 IP에서 하루 50건까지만 만든다', async () => {
      await (await guest())({}).expect(201);
      const ipKeys = sql`${s.rateLimitCounters.counterKey} LIKE 'quote-create:IP:%'`;
      try {
        // 같은 IP의 다른 세션들이 이미 50건을 만든 상태
        await context.db
          .update(s.rateLimitCounters)
          .set({ count: 50 })
          .where(ipKeys);
        const blocked = await (await guest())({}).expect(429);
        expect(blocked.body).toMatchObject({
          error: {
            code: 'RATE_LIMITED',
            details: { reason: 'DAILY_QUOTE_LIMIT' },
          },
        });
        // 회원은 IP로 세지 않는다
        await fixture();
      } finally {
        // 중간에 실패해도 다른 비회원 시험이 같은 IP 카운터로 막히지 않게
        await context.db.delete(s.rateLimitCounters).where(ipKeys);
      }
    });

    it('견적을 버리면 그 견적의 사양서도 삭제 처리하고 품목 파일은 둔다', async () => {
      const f = await fixture();
      const specId = randomUUID();
      await context.db.insert(s.uploadedFiles).values({
        id: specId,
        publicId: `fil_${specId.slice(0, 18)}`,
        ownerId: f.id,
        kind: 'SPEC_DOC',
        format: 'PDF',
        unit: 'MM',
        status: 'UPLOADED',
        uploadKey: `test/${specId}`,
        storageKey: `files/${specId}`,
        originalName: 'spec.pdf',
      });
      await request(app.getHttpServer())
        .patch(`/api/v1/quotes/${f.quote.quoteNo}`)
        .auth(f.token, { type: 'bearer' })
        .send({ specFileId: `fil_${specId.slice(0, 18)}` })
        .expect(200);
      await request(app.getHttpServer())
        .delete(`/api/v1/quotes/${f.quote.quoteNo}`)
        .auth(f.token, { type: 'bearer' })
        .expect(204);
      const deletedAt = async (id: string) =>
        (
          await context.db
            .select({ deletedAt: s.uploadedFiles.deletedAt })
            .from(s.uploadedFiles)
            .where(eq(s.uploadedFiles.id, id))
        )[0]?.deletedAt;
      expect(await deletedAt(specId)).not.toBeNull();
      expect(await deletedAt(f.files[0]!.id)).toBeNull();
    });

    it('필수 후공정 코드를 보내도 받아 주고 저장하지 않는다', async () => {
      const f = await fixture({
        files: 2,
        current: {
          materialCode: 'STD_GREY',
          quantity: 1,
          finishCodes: ['BASIC', 'SANDING'],
        },
      });
      const items = () =>
        context.db
          .select({
            itemNo: s.quoteItems.itemNo,
            finishCodes: s.quoteItems.finishCodes,
          })
          .from(s.quoteItems)
          .innerJoin(s.quotes, eq(s.quotes.id, s.quoteItems.quoteId))
          .where(eq(s.quotes.quoteNo, f.quote.quoteNo))
          .orderBy(s.quoteItems.itemNo);
      expect(await items()).toEqual([
        { itemNo: 1, finishCodes: ['SANDING'] },
        { itemNo: 2, finishCodes: ['SANDING'] },
      ]);
      await request(app.getHttpServer())
        .patch(`/api/v1/quotes/${f.quote.quoteNo}/items/1`)
        .auth(f.token, { type: 'bearer' })
        .send({ finishCodes: ['SUPPORT_REMOVAL', 'BASIC'] })
        .expect(200);
      expect((await items())[0]).toEqual({ itemNo: 1, finishCodes: [] });
    });
  });
});

function fixtureValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null)
    throw new Error('필수 테스트 데이터가 없습니다');
  return value;
}
