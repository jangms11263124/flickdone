import request from 'supertest';
import {
  demoSettingsResponseSchema,
  dfmCheckStatusSchema,
} from '../src/model-jobs/master-mode/master-mode-admin.schema';
import { registerAndLogin } from './support/order-auth.fixture';
import {
  createPricedHarness,
  withFixedEmbedding,
} from './support/priced-harness';
import {
  estimateResult,
  geometryMeasurement,
  measured,
  quoteFixture,
  quoteRequest,
} from './support/quote-calculation.fixture';

type Harness = Awaited<ReturnType<typeof createPricedHarness>>;
let context: Harness;

const RULES = [
  'MESH_ERROR',
  'BUILD_VOLUME',
  'MIN_WALL',
  'MIN_FEATURE',
  'ENCLOSED_CAVITY',
  'OVERHANG',
];

async function setDfm(admin: { authorization: string }, enabled: boolean) {
  const response = await request(context.app.getHttpServer())
    .patch('/api/v1/admin/master-mode')
    .set('Authorization', admin.authorization)
    .send({ dfmCheckEnabled: enabled })
    .expect(200);
  return demoSettingsResponseSchema.parse(response.body);
}

describe('관리자 마스터 모드의 DFM 검증 스위치 — 실제 HTTP·PostgreSQL', () => {
  // 로그인 · 견적 계산을 여러 번 해서 다른 e2e와 함께 돌면 기본 5초를 넘는다
  jest.setTimeout(30_000);
  beforeAll(async () => {
    context = await createPricedHarness(withFixedEmbedding);
  }, 30000);
  afterAll(() => context.close());

  it('끄면 새 견적 계산의 제작 검사가 모두 PASS, 다시 켜면 DFM 판정으로 돌아온다', async () => {
    const admin = await registerAndLogin(context, 'ADMIN');
    const f = await quoteFixture(context);
    // 얇은 벽(재질 기준 0.6mm 미만) → 켜져 있으면 MIN_WALL WARN
    await measured(context, f.files[0]!, { wallThicknessP01Mm: '0.45' }); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)

    const before = estimateResult(
      (await quoteRequest(context, f, 'estimate').expect(200)).body,
    );
    expect(before.items[0]!.dfm.verdict).toBe('WARN');

    // 시연 모델 · 이름 · 고객이 없어도(마스터 모드를 켤 수 없어도) DFM 검증만 끌 수 있다
    const off = await setDfm(admin, false);
    expect(off).toMatchObject({ enabled: false, dfmCheckEnabled: false });
    expect(off.blockers).toContain('NO_MODEL');

    const skipped = estimateResult(
      (await quoteRequest(context, f, 'estimate').expect(200)).body,
    );
    expect(skipped.items[0]!.dfm.verdict).toBe('PASS');
    expect(
      skipped.items[0]!.dfm.checks.map((c) => [c.ruleCode, c.verdict]),
    ).toEqual(RULES.map((rule) => [rule, 'PASS']));
    expect(skipped.reviewRequired).toBe(false);
    expect(skipped.items[0]!.price).not.toBeNull();

    expect((await setDfm(admin, true)).dfmCheckEnabled).toBe(true);
    const after = estimateResult(
      (await quoteRequest(context, f, 'estimate').expect(200)).body,
    );
    expect(after.items[0]!.dfm.verdict).toBe('WARN');
  });

  it('끄면 장비보다 큰 품목도 제작 검사 실패 검토(DFM_FAIL) 없이 금액을 낸다', async () => {
    const admin = await registerAndLogin(context, 'ADMIN');
    const f = await quoteFixture(context, 1, { quantity: 1 });
    const bbox = { x: 480, y: 460, z: 470 };
    await measured(context, f.files[0]!, geometryMeasurement(bbox)); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)

    const before = estimateResult(
      (await quoteRequest(context, f, 'estimate').expect(200)).body,
    );
    expect(before.items[0]!.dfm.verdict).toBe('FAIL');
    expect(before.reviewReasons.map((r) => r.code)).toContain('DFM_FAIL');

    await setDfm(admin, false);
    try {
      const skipped = estimateResult(
        (await quoteRequest(context, f, 'estimate').expect(200)).body,
      );
      expect(skipped.items[0]!.dfm.verdict).toBe('PASS');
      expect(skipped.reviewReasons.map((r) => r.code)).not.toContain(
        'DFM_FAIL',
      );
      expect(skipped.items[0]!.price).not.toBeNull();
    } finally {
      await setDfm(admin, true);
    }
  });

  it('관리자가 아니면 DFM 검증을 바꿀 수 없다', async () => {
    const operator = await registerAndLogin(context, 'OPERATOR');
    const response = await request(context.app.getHttpServer())
      .patch('/api/v1/admin/master-mode')
      .set('Authorization', operator.authorization)
      .send({ dfmCheckEnabled: false });
    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ error: { code: 'FORBIDDEN' } });
  });

  it('배너용 상태는 운영자 · 관리자가 읽고 고객은 읽을 수 없다', async () => {
    const admin = await registerAndLogin(context, 'ADMIN');
    const operator = await registerAndLogin(context, 'OPERATOR');
    const customer = await registerAndLogin(context);
    const read = (who: { authorization: string }) =>
      request(context.app.getHttpServer())
        .get('/api/v1/admin/master-mode/dfm-check')
        .set('Authorization', who.authorization);

    const on = await read(operator);
    expect(on.status).toBe(200);
    expect(dfmCheckStatusSchema.parse(on.body).dfmCheckEnabled).toBe(true);

    await setDfm(admin, false);
    try {
      const off = dfmCheckStatusSchema.parse((await read(operator)).body);
      expect(off.dfmCheckEnabled).toBe(false);
      expect(off.updatedAt).not.toBeNull();
      expect((await read(admin)).body).toMatchObject({
        dfmCheckEnabled: false,
      });
    } finally {
      await setDfm(admin, true);
    }
    expect((await read(customer)).status).toBe(403);
  });
});
