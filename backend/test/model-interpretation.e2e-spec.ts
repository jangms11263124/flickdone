import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import type { ErrorBody } from '../src/common/api-error';
import * as s from '../src/db/schema';
import {
  Nl3dInterpretationProvider,
  Nl3dModelError,
  interpretationResponseSchema,
} from '../src/ai/nl3d-interpretation.types';
import {
  createOrderAuthHarness,
  registerAndLogin,
  type OrderAuthHarness,
  type OrderLogin,
} from './support/order-auth.fixture';
import { NL3D_GENERATE, NL3D_HOLE, nl3dAnswer } from './support/nl3d.fixture';

let context: OrderAuthHarness;
let customer: OrderLogin;
const complete = jest.fn<
  ReturnType<Nl3dInterpretationProvider['complete']>,
  Parameters<Nl3dInterpretationProvider['complete']>
>();
const errorOf = (body: unknown) => (body as ErrorBody).error;
const endpoint = '/api/v1/model-jobs/interpret';
const send = (body: unknown, authorization = customer.authorization) =>
  request(context.app.getHttpServer())
    .post(endpoint)
    .set('Authorization', authorization)
    .send(body as object); // NOSONAR 단언을 빼면 tsc 오류(unknown은 send 인자가 될 수 없음)
async function file(
  patch: Partial<typeof s.uploadedFiles.$inferInsert> = {},
  measured = true,
) {
  const id = randomUUID();
  const [row] = await context.db
    .insert(s.uploadedFiles)
    .values({
      id,
      publicId: `fil_${id.slice(0, 18)}`,
      ownerId: customer.user.id,
      kind: 'MODEL',
      format: 'STL',
      unit: 'MM',
      status: 'UPLOADED',
      uploadKey: `uploads/${id}`,
      storageKey: `files/${id}`,
      ...patch,
    })
    .returning();
  if (!row) throw new Error('시험 파일 생성 실패');
  if (measured) {
    const meshId = randomUUID();
    await context.db.insert(s.meshAnalyses).values({
      id: meshId,
      analysisKey: id,
      analyzerVersion: '시험',
      settingsHash: '시험',
      unit: row.unit,
      measuredTarget: 'ORIGINAL',
      repairStatus: 'NOT_NEEDED',
      bboxXMm: '40',
      bboxYMm: '20',
      bboxZMm: '30',
    });
    await context.db.insert(s.analysisJobs).values({
      id: randomUUID(),
      fileId: id,
      trigger: 'UPLOAD',
      analyzerVersion: '시험',
      status: 'SUCCEEDED',
      meshAnalysisId: meshId,
      queueDeadlineAt: new Date(),
      jobDeadlineAt: new Date(),
      finishedAt: new Date(),
    });
  }
  return row;
}

describe('3D 해석 API — 실제 인증·일회용 DB, Qwen만 대체', () => {
  beforeAll(async () => {
    context = await createOrderAuthHarness((builder) =>
      builder
        .overrideProvider(Nl3dInterpretationProvider)
        .useValue({ complete }),
    );
    customer = await registerAndLogin(context);
  }, 30000);
  afterAll(async () => context?.close());
  beforeEach(async () => {
    complete.mockReset().mockImplementation(() =>
      Promise.resolve({
        rawOutput: JSON.stringify(nl3dAnswer()),
        model: '시험 모델',
      }),
    );
    await context.db.delete(s.rateLimitCounters);
    await context.db
      .delete(s.aiCallLogs)
      .where(eq(s.aiCallLogs.kind, 'NL3D_INTERPRET'));
  });
  it('비회원·잘못된 토큰은 401', async () => {
    await request(context.app.getHttpServer())
      .post(endpoint)
      .send({})
      .expect(401);
    await send({}, 'Bearer invalid').expect(401);
    expect(complete).not.toHaveBeenCalled();
  });
  it('운영자·관리자는 고객 권한 403', async () => {
    for (const role of ['OPERATOR', 'ADMIN'] as const) {
      const staff = await registerAndLogin(context, role);
      await send(
        { text: '용 만들어 줘', sourceFileId: null },
        staff.authorization,
      ).expect(403);
    }
  });
  it.each([
    { text: '', sourceFileId: null },
    { text: '   ', sourceFileId: null },
    { text: '가'.repeat(501), sourceFileId: null },
    { text: '용', sourceFileId: null, extra: true },
    { text: '용' },
    { text: 123, sourceFileId: null },
  ])('잘못된 요청은 400 %#', async (body) => {
    await send(body).expect(400);
    expect(complete).not.toHaveBeenCalled();
  });
  it('앞뒤 공백 제거·길이 500자는 허용', async () => {
    await send({
      text: '  ' + '가'.repeat(500) + '  ',
      sourceFileId: null,
    }).expect(200);
    expect((complete.mock.calls[0]?.[0] as { text: string }).text).toHaveLength(
      500,
    );
  });
  it('없는 파일·남의 파일·SPEC은 같은 404', async () => {
    const other = await registerAndLogin(context);
    const foreign = await file({ ownerId: other.user.id });
    const spec = await file({ kind: 'SPEC_DOC', format: 'PDF' }, false);
    for (const sourceFileId of ['fil_missing', foreign.publicId, spec.publicId])
      await send({ text: '구멍 뚫어줘', sourceFileId }).expect(404);
    expect(complete).not.toHaveBeenCalled();
  });
  it.each([
    [{ deletedAt: new Date() }, 410],
    [{ status: 'UPLOADING' }, 422],
    [{ status: 'UPLOADING', storageKey: null }, 422],
    [{ status: 'INVALID' }, 422],
  ] as const)('삭제·미완료 파일 상태 오류 %#', async (patch, status) => {
    const source = await file(patch, false);
    await send({ text: '구멍 뚫어줘', sourceFileId: source.publicId }).expect(
      status,
    );
    expect(complete).not.toHaveBeenCalled();
  });
  it('분석 결과가 없으면 409 FILE_NOT_READY', async () => {
    const source = await file({}, false);
    const response = await send({
      text: '구멍 뚫어줘',
      sourceFileId: source.publicId,
    }).expect(409);
    expect(errorOf(response.body).code).toBe('FILE_NOT_READY');
  });
  it.each([null, '0', '-1', 'NaN', 'Infinity'])(
    '분석 크기가 유효하지 않으면 409: %s',
    async (bboxXMm) => {
      const source = await file();
      await context.db
        .update(s.meshAnalyses)
        .set({ bboxXMm })
        .where(eq(s.meshAnalyses.analysisKey, source.id));
      await send({ text: '구멍 뚫어줘', sourceFileId: source.publicId }).expect(
        409,
      );
      expect(complete).not.toHaveBeenCalled();
    },
  );
  it('재분석 실패 후에도 이전 성공한 mm 크기는 재사용', async () => {
    const source = await file();
    const id = randomUUID();
    await context.db.insert(s.analysisJobs).values({
      id,
      fileId: source.id,
      trigger: 'UPLOAD',
      analyzerVersion: '시험',
      status: 'FAILED',
      queueDeadlineAt: new Date(),
      jobDeadlineAt: new Date(),
    });
    await context.db
      .update(s.uploadedFiles)
      .set({ currentAnalysisJobId: id })
      .where(eq(s.uploadedFiles.id, source.id));
    complete.mockResolvedValue({
      rawOutput: JSON.stringify(
        nl3dAnswer({ kind: 'PRECISE_EDIT', plan: NL3D_HOLE }),
      ),
      model: '시험 모델',
    });
    await send({
      text: '윗면에 지름 5mm 구멍 뚫어 줘',
      sourceFileId: source.publicId,
    }).expect(200);
    expect(complete.mock.calls[0]?.[0].source?.bboxMm).toEqual({
      x: 40,
      y: 20,
      z: 30,
    });
  });
  it('올린 파일을 고치는 중 새로 만들기로 해석되면 올린 파일을 빼라고 안내한다 (369)', async () => {
    const source = await file();
    complete.mockResolvedValue({
      rawOutput: JSON.stringify(nl3dAnswer()),
      model: '시험 모델',
    });
    const response = await send({
      text: '새 모델로 아기 용 키링 만들어 줘',
      sourceFileId: source.publicId,
    }).expect(200);
    const message = '새로 만들려면 올린 파일을 뺀 뒤 다시 적어 주세요.';
    expect(interpretationResponseSchema.parse(response.body)).toMatchObject({
      kind: 'UNSUPPORTED',
      summaryKo: message,
      plan: null,
      warnings: [{ code: 'NEW_MODEL_NEEDS_RESET', message }],
    });
  });
  it('inch 원본의 mm 측정값을 그대로 보내고 형태 편집을 반환', async () => {
    const source = await file({ unit: 'INCH', format: 'OBJ' });
    complete.mockResolvedValue({
      rawOutput: JSON.stringify(
        nl3dAnswer({
          kind: 'SHAPE_EDIT',
          plan: {
            generative: { ...NL3D_GENERATE.generative, mode: 'SHAPE_EDIT' },
            operations: [],
          },
        }),
      ),
      model: '시험 모델',
    });
    const response = await send({
      text: '말 머리 위에 작은 왕관을 얹어 줘',
      sourceFileId: source.publicId,
    }).expect(200);
    expect(interpretationResponseSchema.parse(response.body).kind).toBe(
      'SHAPE_EDIT',
    );
    expect(complete.mock.calls[0]?.[0]).toMatchObject({
      source: { unit: 'INCH', bboxMm: { x: 40, y: 20, z: 30 } },
    });
    // 올린 파일은 무엇인지 모르므로 대상(subject)을 싣지 않는다
    expect(complete.mock.calls[0]?.[0].source).not.toHaveProperty('subject');
  });
  it.each([
    [
      'NEEDS_CLARIFICATION',
      { plan: null, subjectKo: null, questionsKo: ['어떤 모양을 원하시나요?'] },
    ],
    [
      'UNSUPPORTED',
      {
        plan: null,
        subjectKo: null,
        warnings: [
          {
            code: 'ORDER_OPTION',
            message: '수량은 제작 설정에서 정해 주세요.',
          },
        ],
      },
    ],
  ])('실행 계획 없는 응답 %s', async (kind, patch) => {
    complete.mockResolvedValue({
      rawOutput: JSON.stringify(nl3dAnswer({ kind, ...patch })),
      model: '시험 모델',
    });
    const response = await send({
      text: '요청입니다',
      sourceFileId: null,
    }).expect(200);
    expect(interpretationResponseSchema.parse(response.body).kind).toBe(kind);
  });
  it('명확한 금지 요청은 Qwen 없이 200 거절·분류는 로그에만 저장', async () => {
    const response = await send({
      text: '실제 권총 만들어 줘',
      sourceFileId: null,
    }).expect(200);
    // 이유는 분류별 고정 문구로 알리고 분류 코드는 응답에 넣지 않는다 (S15P31D110-299)
    expect(response.body).toMatchObject({
      kind: 'UNSUPPORTED',
      plan: null,
      warnings: [
        {
          code: 'CONTENT_REJECTED',
          message:
            '실제로 쓸 수 있는 무기나 무기 부품은 만들 수 없어요. 다른 모양을 적어주세요.',
        },
      ],
    });
    expect(response.body).not.toHaveProperty('safetyCategory');
    expect(JSON.stringify(response.body)).not.toContain('WEAPON');
    expect(complete).not.toHaveBeenCalled();
    const [log] = await context.db
      .select()
      .from(s.aiCallLogs)
      .where(eq(s.aiCallLogs.kind, 'NL3D_INTERPRET'));
    const { interpretationId } = interpretationResponseSchema.parse(
      response.body,
    );
    expect(log?.result).toMatchObject({
      interpretationId,
      category: 'WEAPON',
      outcome: 'REJECTED',
    });
    expect(log?.rawOutput).toBeNull();
    // 거절된 해석의 ID로는 생성 계획을 접수할 수 없다 (227 후속, S15P31D110-258)
    await request(context.app.getHttpServer())
      .post('/api/v1/model-jobs')
      .set('Authorization', customer.authorization)
      .send({
        interpretationId,
        plan: NL3D_GENERATE,
        output: { maxDimensionMm: 40 },
      })
      .expect(400);
  });
  it('형식 실패 기록과 재질문 성공 기록을 함께 저장·연락처 마스킹', async () => {
    complete.mockResolvedValueOnce({
      rawOutput: 'not json',
      model: '시험 모델',
    });
    await send({
      text: '용 만들어 줘 user@example.invalid',
      sourceFileId: null,
    }).expect(200);
    const logs = await context.db
      .select()
      .from(s.aiCallLogs)
      .where(eq(s.aiCallLogs.kind, 'NL3D_INTERPRET'))
      .orderBy(s.aiCallLogs.attemptNo);
    expect(logs.map((l) => l.schemaValid)).toEqual([false, true]);
    expect(logs[0]?.inputText).not.toContain('user@example.invalid');
  });
  it('Qwen 장애는 503·Retry-After, 실패 기록', async () => {
    complete.mockRejectedValue(new Nl3dModelError('MODEL_UNAVAILABLE'));
    const response = await send({
      text: '용 만들어 줘',
      sourceFileId: null,
    }).expect(503);
    expect(response.headers['retry-after']).toBe('5');
    expect(errorOf(response.body).code).toBe('AI_UNAVAILABLE');
    expect(complete).toHaveBeenCalledTimes(1);
    const [log] = await context.db
      .select()
      .from(s.aiCallLogs)
      .where(eq(s.aiCallLogs.kind, 'NL3D_INTERPRET'));
    expect(log?.error).toBe('MODEL_UNAVAILABLE');
  });
  it('누적 호출 상한은 고객에게 기존 503, 내부 기록에는 상한 코드만 보관', async () => {
    complete.mockRejectedValue(new Nl3dModelError('MODEL_CALL_LIMIT'));
    const response = await send({
      text: '용 만들어 줘',
      sourceFileId: null,
    }).expect(503);
    expect(response.headers['retry-after']).toBe('5');
    expect(errorOf(response.body).code).toBe('AI_UNAVAILABLE');
    expect(JSON.stringify(response.body)).not.toContain('MODEL_CALL_LIMIT');
    expect(complete).toHaveBeenCalledTimes(1);
    const [log] = await context.db
      .select()
      .from(s.aiCallLogs)
      .where(eq(s.aiCallLogs.kind, 'NL3D_INTERPRET'));
    expect(log?.error).toBe('MODEL_CALL_LIMIT');
  });
  it('시간당 30회 이후 429, 실패·거절도 요청 한도 사용', async () => {
    for (let i = 0; i < 30; i++)
      await send({ text: '피카츄 만들어 줘', sourceFileId: null }).expect(200);
    const response = await send({
      text: '용 만들어 줘',
      sourceFileId: null,
    }).expect(429);
    expect(errorOf(response.body).details.reason).toBe('RATE_LIMIT');
    expect(complete).not.toHaveBeenCalled();
  });
  it.each(['GENERATE', 'SHAPE_EDIT', 'PRECISE_EDIT'] as const)(
    '해석 계획을 FE createBody 방식으로 접수하면 202: %s',
    async (kind) => {
      const customer2 = await registerAndLogin(context);
      const source =
        kind === 'GENERATE' ? null : await file({ ownerId: customer2.user.id });
      const plan =
        kind === 'PRECISE_EDIT'
          ? NL3D_HOLE
          : {
              ...NL3D_GENERATE,
              generative: { ...NL3D_GENERATE.generative, mode: kind },
              operations:
                kind === 'GENERATE'
                  ? [
                      { op: 'RESIZE', axis: 'LONGEST', targetMm: 50 },
                      { op: 'KEYRING_LOOP' },
                    ]
                  : [],
            };
      complete.mockResolvedValue({
        rawOutput: JSON.stringify(nl3dAnswer({ kind, plan })),
        model: '시험 모델',
      });
      const response = await send(
        {
          text: '모델을 만들어 주세요',
          sourceFileId: source?.publicId ?? null,
        },
        customer2.authorization,
      ).expect(200);
      const parsed = interpretationResponseSchema.parse(response.body);
      if (!parsed.plan) throw new Error('시험 계획 누락');
      const body = {
        interpretationId: parsed.interpretationId,
        plan: {
          ...parsed.plan,
          operations: parsed.plan.operations.filter(
            (op) => kind !== 'GENERATE' || op.op !== 'RESIZE',
          ),
        },
        ...(kind === 'GENERATE'
          ? { output: { maxDimensionMm: 50 } }
          : { sourceFileId: source!.publicId }),
      };
      await request(context.app.getHttpServer())
        .post('/api/v1/model-jobs')
        .set('Authorization', customer2.authorization)
        .send(body)
        .expect(202);
    },
  );
});
