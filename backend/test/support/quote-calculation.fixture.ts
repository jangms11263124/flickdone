import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import * as s from '../../src/db/schema';
import { quoteResponseSchema } from '../../src/ai/quote-intake.schema';
import { ANALYZER_VERSION } from '../../src/files/analysis-request';
import {
  finalizedQuoteSchema,
  estimateResponseSchema,
} from '../../src/quotes/quote.schema';
import { registerAndLogin, type OrderAuthHarness } from './order-auth.fixture';
import { dfmAnalysis, sixOrientations, type FixtureBbox } from './dfm.fixture';

export function geometryMeasurement(bbox?: FixtureBbox, overhangRatio = 0.1) {
  const dimensions = bbox ?? { x: 40, y: 20, z: 30 };
  return {
    bboxXMm: String(dimensions.x),
    bboxYMm: String(dimensions.y),
    bboxZMm: String(dimensions.z),
    overhangRatio: String(overhangRatio),
    orientations: sixOrientations(dimensions, overhangRatio).map((o) => ({
      code: o.code,
      bboxMm: {
        x: Number(o.bboxMm.x),
        y: Number(o.bboxMm.y),
        z: Number(o.bboxMm.z),
      },
      overhangRatio: Number(o.overhangRatio),
    })),
  };
}

export async function quoteFixture(
  context: OrderAuthHarness,
  count = 1,
  patch: Record<string, unknown> = {},
) {
  const customer = await registerAndLogin(context);
  const files = [];
  for (let index = 0; index < count; index++) {
    const id = randomUUID();
    const [file] = await context.db
      .insert(s.uploadedFiles)
      .values({
        id,
        publicId: `fil_${id.slice(0, 18)}`,
        ownerId: customer.user.id,
        kind: 'MODEL',
        format: 'STL',
        unit: 'MM',
        status: 'UPLOADED',
        originalName: 'fixture.stl',
        uploadKey: `uploads/${id}`,
        storageKey: `files/${id}`,
      })
      .returning();
    if (!file) throw new Error('테스트 파일 생성 실패');
    files.push(file);
  }
  const response = await request(context.app.getHttpServer())
    .post('/api/v1/quotes')
    .set('Authorization', customer.authorization)
    .send({
      requestText: '회색 레진 50개',
      items: files.map((f) => ({
        fileId: f.publicId,
        materialCode: 'STD_GREY',
        quantity: 50,
        finishCodes: [],
        ...patch,
      })),
    })
    .expect(201);
  const quoteNo = quoteResponseSchema.parse(response.body).quoteNo;
  const [quote] = await context.db
    .select()
    .from(s.quotes)
    .where(eq(s.quotes.quoteNo, quoteNo));
  if (!quote) throw new Error('테스트 견적 생성 실패');
  return { customer, files, quoteNo, quote };
}
export type QuoteFixture = Awaited<ReturnType<typeof quoteFixture>>;
export async function measured(
  context: Pick<OrderAuthHarness, 'db'>,
  file: typeof s.uploadedFiles.$inferSelect,
  patch: Partial<typeof s.meshAnalyses.$inferInsert> = {},
  finishedAt = new Date(),
) {
  const geometry = dfmAnalysis();
  const [analysis] = await context.db
    .insert(s.meshAnalyses)
    .values({
      id: randomUUID(),
      analysisKey: randomUUID(),
      analyzerVersion: ANALYZER_VERSION, // 견적은 현재 분석기 버전의 결과만 쓴다
      settingsHash: 'settings-1',
      unit: 'MM',
      measuredTarget: geometry.measuredTarget,
      repairStatus: geometry.repairStatus,
      ...geometryMeasurement(),
      volumeMm3: String(geometry.volumeMm3),
      surfaceAreaMm2: String(geometry.surfaceAreaMm2),
      isWatertight: geometry.isWatertight,
      isManifold: geometry.isManifold,
      hasSelfIntersection: geometry.hasSelfIntersection,
      wallThicknessP01Mm: String(geometry.wallThicknessP01Mm),
      minFeatureMm: String(geometry.minFeatureMm),
      hasEnclosedCavity: geometry.hasEnclosedCavity,
      embedding: [1, 0],
      embeddingVersion: 'quote-test-v1',
      features: { volume: 1000 },
      ...patch,
    })
    .returning();
  if (!analysis) throw new Error('테스트 분석 생성 실패');
  const [job] = await context.db
    .insert(s.analysisJobs)
    .values({
      id: randomUUID(),
      fileId: file.id,
      trigger: 'UPLOAD',
      analyzerVersion: analysis.analyzerVersion,
      analysisKey: analysis.analysisKey,
      status: 'SUCCEEDED',
      meshAnalysisId: analysis.id,
      finishedAt,
      queueDeadlineAt: new Date(Date.now() + 1800000),
      jobDeadlineAt: new Date(Date.now() + 5400000),
    })
    .returning();
  if (!job) throw new Error('테스트 작업 생성 실패');
  await context.db
    .update(s.uploadedFiles)
    .set({ currentAnalysisJobId: job.id })
    .where(eq(s.uploadedFiles.id, file.id));
  return { analysis, job };
}
/**
 * 미리보기·견적 받기 요청. 본문을 주지 않은 견적 받기는 화면이 확인 창을 거친 것처럼 acceptReview: true로 보낸다
 * (검토 분기 시험이 확인 장치에 막히지 않게, S15P31D110-286). 확인 장치 자체는 본문을 직접 넘겨 시험한다
 */
export function quoteRequest(
  context: OrderAuthHarness,
  f: QuoteFixture,
  action: 'estimate' | 'finalize',
  body?: unknown,
  key?: string,
) {
  const sent = body ?? (action === 'finalize' ? { acceptReview: true } : {});
  const pending = request(context.app.getHttpServer())
    .post(`/api/v1/quotes/${f.quoteNo}/${action}`)
    .set('Authorization', f.customer.authorization)
    .set('Content-Type', 'application/json')
    .send(JSON.stringify(sent));
  return key ? pending.set('Idempotency-Key', key) : pending;
}
export const quoteResult = (body: unknown) => finalizedQuoteSchema.parse(body);
export const estimateResult = (body: unknown) =>
  estimateResponseSchema.parse(body);
