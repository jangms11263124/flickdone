import { randomBytes } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { eq } from 'drizzle-orm';
import request, { type Response } from 'supertest';
import { App } from 'supertest/types';
import { CSRF_HEADER } from '../src/auth/csrf.guard';
import type { ErrorBody } from '../src/common/api-error';
import { DRIZZLE } from '../src/db/drizzle.module';
import * as s from '../src/db/schema';
import { importPolicy } from '../src/db/seed/import-policy';
import {
  policyResponseSchema,
  policyVersionResponseSchema,
  policyVersionsResponseSchema,
  publicFinishesResponseSchema,
  publicMaterialsResponseSchema,
} from '../src/policy/policy.controller';
import { createLocalTestDatabase } from './support/local-test-database';
import { AGREEMENTS, SIGNUP_PROFILE } from './support/order-auth.fixture';
import { samplePolicyFile } from './support/policy-file.sample';

/**
 * 재질·후공정·정책 관리 API (docs/api.md 4장·9장, docs/erd.md 8장).
 * 활성 정책을 바꾸므로 개발 DB가 아니라 일회용 DB에서 돌린다.
 */
const hasDb = Boolean(process.env.DATABASE_URL);
const describeIfDb = hasDb ? describe : describe.skip;
const code = (res: Response) => (res.body as ErrorBody).error.code;
type Policy = ReturnType<typeof policyResponseSchema.parse>;

describeIfDb('정책 관리 API (e2e)', () => {
  let context: Awaited<ReturnType<typeof createLocalTestDatabase>>;
  let app: INestApplication<App>;
  const tokens = { customer: '', operator: '', admin: '' };
  const password = randomBytes(12).toString('base64url');

  const http = () => request(app.getHttpServer());
  const as = (token: string, req: request.Test) =>
    token ? req.set('Authorization', `Bearer ${token}`) : req;
  const current = async () =>
    policyResponseSchema.parse(
      (await as(tokens.admin, http().get('/api/v1/admin/policy')).expect(200))
        .body,
    );
  const patch = (path: string, body: object, token = tokens.admin) =>
    as(token, http().patch(`/api/v1/admin/${path}`).send(body));
  const versionCount = async () =>
    (await context.db.select().from(s.pricingPolicies)).length;

  beforeAll(async () => {
    context = await createLocalTestDatabase();
    await context.db.transaction((tx) => importPolicy(tx, samplePolicyFile));
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { AppModule } =
      require('../src/app.module.js') as typeof import('../src/app.module.js');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(DRIZZLE)
      .useValue(context.db)
      .compile();
    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();

    for (const role of ['customer', 'operator', 'admin'] as const) {
      const email = `${role}@e2e.test`;
      const res = await http()
        .post('/api/v1/auth/signup')
        .set(CSRF_HEADER, 'XMLHttpRequest')
        .send({ email, password, ...SIGNUP_PROFILE, agreements: AGREEMENTS })
        .expect(201);
      tokens[role] = (res.body as { accessToken: string }).accessToken;
      await context.db
        .update(s.users)
        .set({ role: role.toUpperCase() as 'CUSTOMER' | 'OPERATOR' | 'ADMIN' })
        .where(eq(s.users.email, email));
    }
  });

  afterAll(async () => {
    await app?.close();
    await context?.dispose();
  });

  it('공개 재질·후공정: 로그인 없이 활성만, 원가 값 없이 고를 수 있는 두께·후공정', async () => {
    const materials = publicMaterialsResponseSchema.parse(
      (await http().get('/api/v1/materials').expect(200)).body,
    );
    expect(materials.items).toEqual([
      {
        code: 'STD_GREY',
        name: '스탠다드 그레이',
        minWallMm: 0.6,
        layerHeightsMm: [0.05, 0.1],
        finishes: ['BASIC', 'SUPPORT_REMOVAL'],
      },
    ]);
    const finishes = publicFinishesResponseSchema.parse(
      (await http().get('/api/v1/finishes').expect(200)).body,
    );
    expect(finishes.items.map((f) => [f.code, f.required])).toEqual([
      ['BASIC', true],
      ['SUPPORT_REMOVAL', true],
    ]);
  });

  it('권한: 조회는 운영자·관리자, 수정은 관리자만', async () => {
    const path = '/api/v1/admin/policy';
    expect(code(await http().get(path).expect(401))).toBe('LOGIN_REQUIRED');
    await as(tokens.customer, http().get(path)).expect(403);
    await as(tokens.operator, http().get(path)).expect(200);
    await as(
      tokens.operator,
      http().get('/api/v1/admin/pricing-policies'),
    ).expect(200);
    const { version } = await current();
    expect(
      code(
        await patch(
          'materials',
          {
            baseVersion: version,
            materials: [{ code: 'STD_GREY', pricePerCm3Krw: 1 }],
          },
          tokens.operator,
        ).expect(403),
      ),
    ).toBe('FORBIDDEN');
  });

  it('저장 1번 = 새 버전 1개: 이전 RETIRED, 테이블·스냅샷 반영, 저장한 관리자 기록', async () => {
    const before = await current();
    const res = await patch('materials', {
      baseVersion: before.version,
      changeNote: '단가 인상',
      materials: [{ code: 'STD_GREY', pricePerCm3Krw: 400 }],
    }).expect(200);
    const saved: Policy = policyResponseSchema.parse(res.body);
    expect(saved.version).not.toBe(before.version);
    expect(saved.materials[0]?.pricePerCm3Krw).toBe(400);
    expect(saved.changeNote).toBe('단가 인상');
    expect((await current()).version).toBe(saved.version);

    const rows = await context.db.select().from(s.pricingPolicies);
    expect(rows.find((r) => r.version === before.version)?.status).toBe(
      'RETIRED',
    );
    const [admin] = await context.db
      .select({ id: s.users.id })
      .from(s.users)
      .where(eq(s.users.email, 'admin@e2e.test'));
    expect(rows.find((r) => r.version === saved.version)).toMatchObject({
      status: 'ACTIVE',
      publishedBy: admin?.id,
    });
    const [grey] = await context.db
      .select({ price: s.materials.pricePerCm3Krw })
      .from(s.materials)
      .where(eq(s.materials.code, 'STD_GREY'));
    expect(grey?.price).toBe(400);
  });

  it('baseVersion이 최신이 아니면 409 POLICY_VERSION_CONFLICT, 아무것도 안 바뀜', async () => {
    const { version } = await current();
    await patch('materials', {
      baseVersion: version,
      materials: [{ code: 'STD_GREY', name: '먼저 저장' }],
    }).expect(200);
    const count = await versionCount();
    const res = await patch('materials', {
      baseVersion: version,
      materials: [{ code: 'STD_GREY', name: '늦게 저장' }],
    }).expect(409);
    expect(code(res)).toBe('POLICY_VERSION_CONFLICT');
    expect(await versionCount()).toBe(count);
    expect((await current()).materials[0]?.name).toBe('먼저 저장');
  });

  it('같은 baseVersion으로 동시에 2번 저장하면 하나만 성공', async () => {
    const { version } = await current();
    const results = await Promise.all(
      ['A', 'B'].map((name) =>
        patch('materials', {
          baseVersion: version,
          materials: [{ code: 'STD_GREY', name }],
        }),
      ),
    );
    expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
      200, 409,
    ]);
  });

  it('저장 시 검증 위반은 400이고 아무것도 안 바뀜 (필수 후공정 비활성화)', async () => {
    const { version } = await current();
    const count = await versionCount();
    const res = await patch('finishes', {
      baseVersion: version,
      finishes: [{ code: 'BASIC', active: false }],
    }).expect(400);
    expect(code(res)).toBe('VALIDATION_FAILED');
    expect(await versionCount()).toBe(count);
  });

  it('되물음 최대 횟수가 1~10 밖이면 400이고 아무것도 안 바뀜 (Jira 241)', async () => {
    const { version, settings } = await current();
    const count = await versionCount();
    const res = await patch('settings/REVIEW', {
      baseVersion: version,
      value: { ...settings.REVIEW, ai_clarification_max_rounds: 0 },
    }).expect(400);
    expect((res.body as ErrorBody).error.details.fields).toEqual([
      expect.objectContaining({ path: 'value.ai_clarification_max_rounds' }),
    ]);
    const whole = await patch('policy', {
      baseVersion: version,
      settings: {
        REVIEW: { ...settings.REVIEW, ai_clarification_max_rounds: 11 },
      },
    }).expect(400);
    expect((whole.body as ErrorBody).error.details.fields).toEqual([
      expect.objectContaining({
        path: 'settings.REVIEW.ai_clarification_max_rounds',
      }),
    ]);
    expect(await versionCount()).toBe(count);
  });

  it('재질 추가(201) 후 공개 목록에 보이고, 비활성화하면 바로 빠진다', async () => {
    const tough = {
      code: 'TOUGH',
      name: '터프',
      pricePerCm3Krw: 500,
      densityGCm3: 1.2,
      supportFactor: 0.2,
      minWallMm: 0.8,
      secPerLayer: { '0.10': 4 },
      finishesAllowed: ['BASIC', 'SUPPORT_REMOVAL'],
    };
    const { version } = await current();
    const added = await as(
      tokens.admin,
      http()
        .post('/api/v1/admin/materials')
        .send({ baseVersion: version, materials: [tough] }),
    ).expect(201);
    const publicCodes = async () =>
      publicMaterialsResponseSchema
        .parse((await http().get('/api/v1/materials').expect(200)).body)
        .items.map((m) => m.code);
    expect(await publicCodes()).toEqual(['STD_GREY', 'TOUGH']);

    await patch('materials', {
      baseVersion: policyResponseSchema.parse(added.body).version,
      materials: [{ code: 'TOUGH', active: false }],
    }).expect(200);
    expect(await publicCodes()).toEqual(['STD_GREY']);
    expect((await current()).materials.map((m) => m.code)).toContain('TOUGH'); // 관리 화면에는 남음
  });

  it('설정은 키별 형식으로 검사하고 값 전체를 바꾼다', async () => {
    const { version } = await current();
    expect(
      code(
        await patch('settings/NOPE', {
          baseVersion: version,
          value: {},
        }).expect(400),
      ),
    ).toBe('VALIDATION_FAILED');
    const bad = await patch('settings/ORDER', {
      baseVersion: version,
      value: { auto_queue_on_paid: 'yes' },
    }).expect(400);
    expect((bad.body as ErrorBody).error.details.fields).toEqual([
      expect.objectContaining({ path: 'value.auto_queue_on_paid' }),
    ]);

    const res = await patch('settings/ORDER', {
      baseVersion: version,
      value: { auto_queue_on_paid: true },
    }).expect(200);
    expect(policyResponseSchema.parse(res.body).settings.ORDER).toEqual({
      auto_queue_on_paid: true,
    });
  });

  it('장비 추가·수정', async () => {
    const { version } = await current();
    const added = await as(
      tokens.admin,
      http()
        .post('/api/v1/admin/machine-profiles')
        .send({
          baseVersion: version,
          machineProfile: {
            code: 'SLA_F4B',
            name: '예비 장비',
            buildXMm: 200,
            buildYMm: 125,
            buildZMm: 210,
            setupSeconds: 600,
            hourlyRateKrw: 12000,
            layerHeightsMm: [0.1],
            defaultLayerHeightMm: 0.1,
            active: false,
          },
        }),
    ).expect(201);
    const res = await patch('machine-profiles/SLA_F4', {
      baseVersion: policyResponseSchema.parse(added.body).version,
      name: 'Form 4',
    }).expect(200);
    const machines = policyResponseSchema.parse(res.body).machineProfiles;
    expect(machines.map((m) => [m.code, m.name])).toEqual([
      ['SLA_F4', 'Form 4'],
      ['SLA_F4B', '예비 장비'],
    ]);
  });

  it('버전 이력은 최신순 + 페이지, 버전별 스냅샷 조회, 없는 버전은 404', async () => {
    const latest = await current();
    const list = policyVersionsResponseSchema.parse(
      (
        await as(
          tokens.operator,
          http().get('/api/v1/admin/pricing-policies?page=1&size=2'),
        ).expect(200)
      ).body,
    );
    expect(list).toMatchObject({
      page: 1,
      size: 2,
      total: await versionCount(),
    });
    expect(list.items).toHaveLength(2);
    expect(list.items[0]).toMatchObject({
      version: latest.version,
      status: 'ACTIVE',
      // 가입할 때 이름이 필수라 저장한 관리자의 이름이 남는다 (2차 QA 24)
      publishedBy: { name: SIGNUP_PROFILE.name },
    });

    const one = policyVersionResponseSchema.parse(
      (
        await as(
          tokens.operator,
          http().get(
            `/api/v1/admin/pricing-policies/${encodeURIComponent(latest.version)}`,
          ),
        ).expect(200)
      ).body,
    );
    expect(one).toEqual({ ...latest, status: 'ACTIVE' });
    await as(
      tokens.operator,
      http().get('/api/v1/admin/pricing-policies/none'),
    ).expect(404);
  });

  it('강등된 관리자는 다음 수정부터 403', async () => {
    await context.db
      .update(s.users)
      .set({ role: 'OPERATOR' })
      .where(eq(s.users.email, 'admin@e2e.test'));
    const { version } = policyResponseSchema.parse(
      (await as(tokens.admin, http().get('/api/v1/admin/policy')).expect(200))
        .body,
    );
    await patch('materials', {
      baseVersion: version,
      materials: [{ code: 'STD_GREY', name: 'x' }],
    }).expect(403);
  });
});
