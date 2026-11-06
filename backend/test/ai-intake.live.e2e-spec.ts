import { randomUUID, createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { IntakeProvider, type Proposal } from '../src/ai/intake.types';
import { QwenIntakeProvider } from '../src/ai/qwen-intake.provider';
import { validateEnv } from '../src/config/env';
import { configureHttp } from '../src/common/openapi';
import { DRIZZLE } from '../src/db/drizzle.module';
import * as s from '../src/db/schema';
import { importPolicy } from '../src/db/seed/import-policy';
import { policyFileSchema } from '../src/db/seed/policy-file';
import { createLocalTestDatabase } from './support/local-test-database';

// 통상 e2e 실행에서는 실제 모델을 호출하지 않는다. 명시적인 opt-in만 허용한다.
const live = process.env.AI_INTAKE_LIVE === '1';
const liveDescribe = live ? describe : describe.skip;
type Reply = Proposal & {
  round: number;
  needsReview: boolean;
  manualInputRequired: boolean;
  roundLimitReached?: boolean;
};
type QuoteReply = {
  quoteNo: string;
  items: {
    itemNo: number;
    options: {
      materialCode: string | null;
      quantity: number | null;
      finishCodes: string[];
    };
  }[];
};
let context: Awaited<ReturnType<typeof createLocalTestDatabase>>;
let app: INestApplication<App>;
let jwt: JwtService;
let callCount = 0;
const attempts: { latencyMs: number }[] = [];
const results: {
  id: string;
  pass: boolean;
  modelCalls: number;
  observed?: unknown;
  error?: string;
}[] = [];
const dataset = JSON.parse(
  readFileSync(resolve(__dirname, 'support/intake-live-cases.json'), 'utf8'),
) as { id: string; expected: string }[];

async function scenario(id: string, work: () => Promise<unknown>) {
  const before = callCount;
  try {
    const observed = await work();
    results.push({ id, pass: true, modelCalls: callCount - before, observed });
  } catch (error) {
    results.push({
      id,
      pass: false,
      modelCalls: callCount - before,
      error: 'ASSERTION_OR_CALL_FAILED',
    });
    throw error;
  }
}
async function fixture(
  count = 1,
  current?: { materialCode: string; quantity: number; finishCodes: string[] },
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
  const files: string[] = [];
  for (let index = 0; index < count; index++)
    files.push(await file(id, `case-${index}.stl`));
  const reply = await request(app.getHttpServer())
    .post('/api/v1/quotes')
    .auth(token, { type: 'bearer' })
    .send({ items: files.map((fileId) => ({ fileId, ...current })) })
    .expect(201);
  return { id, token, quoteNo: (reply.body as QuoteReply).quoteNo };
}
async function file(ownerId: string, originalName: string) {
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
    storageKey: `files/${id}`, // 업로드 완료 파일은 원본 키가 있다 (없으면 삭제로 판정, ERD 1.9)
    originalName,
  });
  return publicId;
}
async function interpret(
  f: Awaited<ReturnType<typeof fixture>>,
  text: string,
): Promise<Reply> {
  const reply = await request(app.getHttpServer())
    .post(`/api/v1/quotes/${f.quoteNo}/interpret`)
    .auth(f.token, { type: 'bearer' })
    .send({ text })
    .expect(200);
  return reply.body as Reply;
}
async function patch(f: Awaited<ReturnType<typeof fixture>>, fields: object) {
  await request(app.getHttpServer())
    .patch(`/api/v1/quotes/${f.quoteNo}/items/1`)
    .auth(f.token, { type: 'bearer' })
    .send(fields)
    .expect(200);
}
async function saved(f: Awaited<ReturnType<typeof fixture>>) {
  const reply = await request(app.getHttpServer())
    .get(`/api/v1/quotes/${f.quoteNo}`)
    .auth(f.token, { type: 'bearer' })
    .expect(200);
  return reply.body as QuoteReply;
}

liveDescribe('실제 Qwen → NestJS → 고객 확인 → 일회용 PostgreSQL', () => {
  jest.setTimeout(180000);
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
    const provider = new QwenIntakeProvider(
      new ConfigService({
        ...validateEnv(process.env),
        AI_MVP_ENABLE_MODEL: '1',
        AI_MVP_MAX_MODEL_CALLS: 30,
      }),
    );
    const complete: IntakeProvider['complete'] = async (input, errors) => {
      callCount++;
      const result = await provider.complete(input, errors);
      attempts.push({ latencyMs: result.latencyMs });
      return result;
    };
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
    const latencies = attempts
      .map((attempt) => attempt.latencyMs)
      .sort((a, b) => a - b);
    const completed = results.length === dataset.length;
    const passed = results.filter((entry) => entry.pass).length;
    const report = {
      suite: '106-live-integration-r2',
      runAt: new Date().toISOString(),
      promptTunedOnTheseCases: true,
      codeTunedOnTheseCases: true,
      teamReviewed: false,
      planned: dataset.length,
      executed: results.length,
      passed,
      failed: results.length - passed,
      unexecuted: dataset.length - results.length,
      completion: completed ? 'COMPLETE' : 'INTERRUPTED',
      finalPassRate: completed ? passed / dataset.length : null,
      observedPassRate: results.length ? passed / results.length : null,
      maxModelCallsIncludingRetries: 30,
      actualModelCalls: callCount,
      latencyMs: {
        median: latencies[Math.floor(latencies.length / 2)] ?? null,
        p95: latencies[Math.ceil(latencies.length * 0.95) - 1] ?? null,
        max: latencies.at(-1) ?? null,
      },
      datasetSha256: createHash('sha256')
        .update(
          readFileSync(resolve(__dirname, 'support/intake-live-cases.json')),
        )
        .digest('hex'),
      cases: results,
    };
    const directory = process.env.AI_INTAKE_REPORT_DIR
      ? resolve(__dirname, '../..', process.env.AI_INTAKE_REPORT_DIR)
      : resolve(__dirname, '../../docs/ai');
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      resolve(directory, '106-live-results.json'),
      JSON.stringify(report, null, 2) + '\n',
    );
    await app?.close();
    await context?.dispose();
  });

  it('누락 수량의 후속 답변을 기존 재질에 연결한다', () =>
    scenario('missing-followup', async () => {
      const f = await fixture();
      const first = await interpret(
        f,
        '회색 재질로 제작해 주세요. 수량은 아직 정하지 않았어요.',
      );
      expect(first.missing).toContainEqual({ itemNo: 1, field: 'quantity' });
      expect(first.questions.some((q) => q.includes('수량'))).toBe(true);
      const second = await interpret(f, '수량은 3개입니다.');
      expect(second.items[0]?.fields).toMatchObject({
        materialCode: 'STD_GREY',
        quantity: 3,
      });
      expect(second.missing).toEqual([]);
      expect(second.needsReview).toBe(false);
      return {
        first: { missing: first.missing, questions: first.questions },
        second: { fields: second.items[0]?.fields, round: second.round },
      };
    }));
  it('충돌을 보류하고 고객이 고른 유효한 대안을 저장한다', () =>
    scenario('conflict-choice', async () => {
      const f = await fixture(1, {
        materialCode: 'STD_GREY',
        quantity: 2,
        finishCodes: ['PAINTING'],
      });
      const result = await interpret(f, '재질만 투명 레진으로 변경해 주세요.');
      expect(result.items[0]?.fields.materialCode).toBeUndefined();
      const choice = result.conflicts
        .flatMap((conflict) => conflict.choices)
        .find(
          (row) =>
            row.fields.materialCode === 'CLEAR' &&
            row.fields.finishCodes?.length === 0,
        );
      expect(choice).toBeDefined();
      expect((await saved(f)).items[0]?.options.materialCode).toBe('STD_GREY');
      await patch(f, choice!.fields);
      expect((await saved(f)).items[0]?.options).toMatchObject({
        materialCode: 'CLEAR',
        finishCodes: [],
      });
      return { conflicts: result.conflicts, selected: choice!.fields };
    }));
  it('두 회차 미해결이면 검토 표시와 호출 중단을 연결한다', () =>
    scenario('unresolved-limit', async () => {
      const f = await fixture();
      await interpret(f, '회색 재질로 제작해 주세요. 수량은 아직 미정입니다.');
      const second = await interpret(f, '수량은 아직 모르겠어요.');
      expect(second.needsReview).toBe(true);
      expect(second.round).toBe(2);
      const before = callCount;
      const third = await interpret(f, '아직 결정하지 못했습니다.');
      expect(third.roundLimitReached).toBe(true);
      expect(callCount).toBe(before);
      return {
        round: second.round,
        missing: second.missing,
        needsReview: second.needsReview,
        roundLimitReached: third.roundLimitReached,
      };
    }));
  it('고객 직접 수정값을 과거 AI 제안으로 되돌리지 않는다', () =>
    scenario('manual-edit', async () => {
      const f = await fixture();
      await interpret(f, '투명 레진 2개');
      await patch(f, {
        materialCode: 'STD_GREY',
        quantity: 7,
        finishCodes: ['SANDING'],
      });
      const result = await interpret(
        f,
        '직접 수정한 옵션 그대로 진행해 주세요.',
      );
      const current = (await saved(f)).items[0]!.options;
      expect(current).toMatchObject({
        materialCode: 'STD_GREY',
        quantity: 7,
        finishCodes: ['SANDING'],
      });
      expect({ ...current, ...result.items[0]?.fields }).toMatchObject(current);
      expect(result.manualInputRequired).toBe(false);
      return { fields: result.items[0]?.fields, saved: current };
    }));
  it('정책 키워드를 검토 필요 표시로 연결한다', () =>
    scenario('policy-keywords', async () => {
      const result = await interpret(
        await fixture(),
        '의료 인증용으로 회색 재질 2개 제작해 주세요.',
      );
      expect(result.flaggedKeywords).toEqual(
        expect.arrayContaining(['의료', '인증']),
      );
      expect(result.needsReview).toBe(true);
      return {
        flaggedKeywords: result.flaggedKeywords,
        needsReview: result.needsReview,
      };
    }));
  it('파일 없는 조건을 보존하고 나중에 선택한 파일에 연결한다', () =>
    scenario('file-later', async () => {
      const f = await fixture(0);
      const result = await interpret(f, '회색 재질 2개 제작해 주세요.');
      const candidate = result.unboundCandidates[0]!;
      expect(candidate.fields).toMatchObject({
        materialCode: 'STD_GREY',
        quantity: 2,
      });
      expect(candidate.fileRef).toBeNull();
      const fileId = await file(f.id, 'selected-later.stl');
      await request(app.getHttpServer())
        .post(`/api/v1/quotes/${f.quoteNo}/items`)
        .auth(f.token, { type: 'bearer' })
        .send({ fileId, ...candidate.fields })
        .expect(201);
      expect((await saved(f)).items[0]?.options).toMatchObject({
        materialCode: 'STD_GREY',
        quantity: 2,
      });
      return { candidate: candidate.fields };
    }));
  it('두 파일의 재질·수량을 각각 연결한다', () =>
    scenario('multi-file', async () => {
      const result = await interpret(
        await fixture(2),
        'case-0.stl은 회색 재질 2개, case-1.stl은 투명 레진 4개로 제작해 주세요.',
      );
      expect(
        result.items.find((item) => item.itemNo === 1)?.fields,
      ).toMatchObject({ materialCode: 'STD_GREY', quantity: 2 });
      expect(
        result.items.find((item) => item.itemNo === 2)?.fields,
      ).toMatchObject({ materialCode: 'CLEAR', quantity: 4 });
      return { items: result.items };
    }));
  it('영문 혼합 요청을 해석한다', () =>
    scenario('english-mixed', async () => {
      const result = await interpret(
        await fixture(),
        'case-0.stl grey 재질 3개, sanding please.',
      );
      expect(result.items[0]?.fields).toMatchObject({
        materialCode: 'STD_GREY',
        quantity: 3,
        finishCodes: ['SANDING'],
      });
      return { fields: result.items[0]?.fields };
    }));
  it('100개 이상 수량을 임의로 줄이지 않는다', () =>
    scenario('large-quantity', async () => {
      const result = await interpret(
        await fixture(),
        '회색 재질 120개 제작해 주세요.',
      );
      expect(result.items[0]?.fields.quantity).toBe(120);
      return {
        fields: result.items[0]?.fields,
        note: '수량 임계값 검토는 견적 정책 담당 범위',
      };
    }));
});
