import { samplePolicyFile } from '../../test/support/policy-file.sample';
import { ApiError } from '../common/api-error';
import { toSnapshot } from '../db/seed/import-policy';
import { policyFileSchema } from '../db/seed/policy-file';
import {
  applyChanges,
  selectableLayerHeights,
  validatePolicy,
} from './policy-edit';
import {
  machinePatchSchema,
  POLICY_LIMITS,
  policyPatchSchema,
  policySnapshotSchema,
  settingSchemas,
  settingWriteSchemas,
  type Material,
  type PolicyChanges,
} from './policy.schema';

// 시드가 만드는 스냅샷이 관리 API의 엄격한 형식을 통과해야 한다 (통과 못 하면 여기서 실패)
const base = policySnapshotSchema.parse(toSnapshot(samplePolicyFile));
const material = (over: Partial<Material> = {}): Material => ({
  code: 'TOUGH',
  name: '터프',
  pricePerCm3Krw: 500,
  densityGCm3: 1.2,
  supportFactor: 0.2,
  minWallMm: 0.8,
  secPerLayer: { '0.10': 4 },
  finishesAllowed: ['BASIC', 'SUPPORT_REMOVAL'],
  active: true,
  ...over,
});

/** 400 VALIDATION_FAILED이고 details.fields에 이 경로가 있어야 한다 */
function expectInvalid(run: () => unknown, path: string) {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    const e = error as ApiError;
    expect([e.status, e.code]).toEqual([400, 'VALIDATION_FAILED']);
    const fields = (e.details as { fields: { path: string }[] }).fields;
    expect(fields.map((f) => f.path)).toContain(path);
    return;
  }
  throw new Error('400이 나와야 함');
}
const save = (changes: PolicyChanges) =>
  validatePolicy(applyChanges(base, changes));

describe('정책 수정 적용·저장 시 검증 (docs/erd.md 8.2)', () => {
  it('수정은 보낸 필드만 바꾸고 원본 스냅샷은 그대로 둔다', () => {
    const next = applyChanges(base, {
      update: { materials: [{ code: 'STD_GREY', pricePerCm3Krw: 400 }] },
    });
    expect(next.materials[0]).toMatchObject({
      pricePerCm3Krw: 400,
      minWallMm: 0.6,
    });
    expect(base.materials[0]?.pricePerCm3Krw).toBe(350);
  });

  it('추가·설정 교체가 함께 반영되고 검증을 통과한다', () => {
    const settings = { ORDER: { auto_queue_on_paid: true } };
    const next = applyChanges(base, {
      add: { materials: [material()] },
      settings,
    });
    expect(next.materials.map((m) => m.code)).toEqual(['STD_GREY', 'TOUGH']);
    expect(next.settings.ORDER).toEqual(settings.ORDER);
    expect(next.settings.PRICING).toEqual(base.settings.PRICING);
    expect(() => validatePolicy(next)).not.toThrow();
  });

  it('없는 code 수정, 이미 있는 code 추가, 한 요청 안 중복은 400', () => {
    expectInvalid(
      () => applyChanges(base, { update: { finishes: [{ code: 'NOPE' }] } }),
      'finishes.0.code',
    );
    expectInvalid(
      () =>
        applyChanges(base, {
          add: { materials: [material({ code: 'STD_GREY' })] },
        }),
      'materials.0.code',
    );
    expectInvalid(
      () =>
        applyChanges(base, { add: { materials: [material(), material()] } }),
      'materials.1.code',
    );
  });

  it('활성 재질의 허용 후공정에 필수 후공정이 빠지면 400, 비활성 재질은 허용', () => {
    const missing = { finishesAllowed: ['BASIC'] };
    expectInvalid(
      () => save({ add: { materials: [material(missing)] } }),
      'materials.TOUGH.finishesAllowed',
    );
    expect(() =>
      save({ add: { materials: [material({ ...missing, active: false })] } }),
    ).not.toThrow();
  });

  it('없는 후공정 code를 허용 목록에 넣으면 400', () => {
    expectInvalid(
      () =>
        save({
          add: {
            materials: [
              material({
                finishesAllowed: ['BASIC', 'SUPPORT_REMOVAL', 'GOLD'],
              }),
            ],
          },
        }),
      'materials.TOUGH.finishesAllowed',
    );
  });

  it('필수 후공정은 비활성화할 수 없다', () => {
    expectInvalid(
      () => save({ update: { finishes: [{ code: 'BASIC', active: false }] } }),
      'finishes.BASIC.active',
    );
  });

  it('활성 재질·활성 장비가 0개면 400', () => {
    expectInvalid(
      () =>
        save({ update: { materials: [{ code: 'STD_GREY', active: false }] } }),
      'materials',
    );
    expectInvalid(
      () =>
        save({
          update: { machineProfiles: [{ code: 'SLA_F4', active: false }] },
        }),
      'machineProfiles',
    );
  });

  it('RAG 기본 계수가 clamp 범위 밖이면 400, 경계값은 통과 (Jira 340)', () => {
    const rag = (v: number) => ({
      settings: { RAG: { ...base.settings.RAG, default_when_no_match: v } },
    });
    const { clamp_min, clamp_max } = base.settings.RAG;
    for (const v of [clamp_min - 0.01, clamp_max + 0.01])
      expectInvalid(() => save(rag(v)), 'settings.RAG.default_when_no_match');
    for (const v of [clamp_min, clamp_max])
      expect(() => save(rag(v))).not.toThrow();
  });

  it('기본 장비가 없거나 비활성이면 400, 기본 두께가 장비 두께 목록에 없으면 400', () => {
    expectInvalid(
      () =>
        save({
          settings: {
            PRICING: { ...base.settings.PRICING, default_machine_code: 'X' },
          },
        }),
      'settings.PRICING.default_machine_code',
    );
    expectInvalid(
      () =>
        save({
          update: {
            machineProfiles: [{ code: 'SLA_F4', defaultLayerHeightMm: 0.025 }],
          },
        }),
      'machineProfiles.SLA_F4.defaultLayerHeightMm',
    );
  });

  it('활성 재질의 두께가 기본 장비 두께와 하나도 안 겹치면 400 (견적이 전부 실패하므로), 비활성 재질은 허용', () => {
    const none = { '0.30': 4 }; // 기본 장비 layerHeightsMm에 없는 값만
    expectInvalid(
      () =>
        save({
          update: { materials: [{ code: 'STD_GREY', secPerLayer: none }] },
        }),
      'materials.STD_GREY.secPerLayer',
    );
    expect(() =>
      save({
        add: { materials: [material({ secPerLayer: none, active: false })] },
      }),
    ).not.toThrow();
  });

  it('옛 스냅샷의 되물음 0회도 읽히고, 다른 항목 저장을 막지 않는다 (Jira 241)', () => {
    const old = policySnapshotSchema.parse({
      ...base,
      settings: {
        ...base.settings,
        REVIEW: { ...base.settings.REVIEW, ai_clarification_max_rounds: 0 },
      },
    });
    expect(() =>
      validatePolicy(
        applyChanges(old, {
          update: { materials: [{ code: 'STD_GREY', pricePerCm3Krw: 400 }] },
        }),
      ),
    ).not.toThrow();
  });
});

describe('고를 수 있는 레이어 두께 (docs/erd.md 8.5)', () => {
  it('재질이 지원하는 두께 ∩ 기본 장비 두께, 오름차순', () => {
    const both = material({ secPerLayer: { '0.10': 4, '0.05': 3.5 } });
    expect(selectableLayerHeights(base, both)).toEqual([0.05, 0.1]);
    expect(selectableLayerHeights(base, material())).toEqual([0.1]);
  });
});

describe('요청 형식 검증 (zod)', () => {
  const body = (materials: unknown[]) => ({ baseVersion: 'v', materials });

  it('음수 단가·두께 키 형식·모르는 필드·code 없는 수정은 거부', () => {
    for (const bad of [
      { code: 'STD_GREY', pricePerCm3Krw: -1 },
      { code: 'STD_GREY', secPerLayer: { '0.105': 4 } },
      { code: 'STD_GREY', secPerLayer: {} },
      { code: 'STD_GREY', finishesAllowed: ['BASIC', 'BASIC'] },
      { code: 'STD_GREY', price: 1 },
      { pricePerCm3Krw: 1 },
    ]) {
      expect(policyPatchSchema.safeParse(body([bad])).success).toBe(false);
    }
    expect(
      policyPatchSchema.safeParse(body([{ code: 'STD_GREY', name: '회색' }]))
        .success,
    ).toBe(true);
  });

  it("두께 키 '0.1'은 DB 형식 '0.10'으로 맞춘다 (이전 시드 데이터 호환)", () => {
    const parsed = policyPatchSchema.parse(
      body([{ code: 'STD_GREY', secPerLayer: { '0.1': 4, '0.05': 3.5 } }]),
    );
    expect(parsed.materials?.[0]?.secPerLayer).toEqual({
      '0.10': 4,
      '0.05': 3.5,
    });
  });

  it('되물음 최대 횟수는 저장 요청·시드 파일에서 AI 해석이 읽는 1~10만 받는다 (Jira 241)', () => {
    const review = (rounds: number, extra = {}) => ({
      ...base.settings.REVIEW,
      ai_clarification_max_rounds: rounds,
      ...extra,
    });
    const seed = (rounds: number) =>
      policyFileSchema.safeParse({
        ...samplePolicyFile,
        review_rules: {
          ...samplePolicyFile.review_rules,
          ai_clarification_max_rounds: rounds,
        },
      }).success;
    for (const rounds of [0, 11]) {
      expect(settingWriteSchemas.REVIEW.safeParse(review(rounds)).success).toBe(
        false,
      );
      expect(
        policyPatchSchema.safeParse({
          baseVersion: 'v',
          settings: { REVIEW: review(rounds) },
        }).success,
      ).toBe(false);
      expect(seed(rounds)).toBe(false);
    }
    for (const rounds of [1, 10]) {
      expect(settingWriteSchemas.REVIEW.safeParse(review(rounds)).success).toBe(
        true,
      );
      expect(seed(rounds)).toBe(true);
    }
    // 좁힌 형식도 모르는 필드는 그대로 거부
    expect(
      settingWriteSchemas.REVIEW.safeParse(review(2, { nope: 1 })).success,
    ).toBe(false);
  });

  it('금액·장비 값은 저장할 때만 운영 상한(POLICY_LIMITS)을 넘으면 거부하고, 옛 스냅샷은 그대로 읽는다', () => {
    const ok = (patch: object) => policyPatchSchema.safeParse(patch).success;
    const L = POLICY_LIMITS;
    const materialAt = (krw: number) =>
      body([{ code: 'STD_GREY', pricePerCm3Krw: krw }]);
    expect(ok(materialAt(L.materialPricePerCm3Krw))).toBe(true);
    expect(ok(materialAt(L.materialPricePerCm3Krw + 1))).toBe(false);
    const finishAt = (over: object) => ({
      baseVersion: 'v',
      finishes: [{ code: 'BASIC', ...over }],
    });
    expect(
      ok(finishAt({ baseKrw: L.finishBaseKrw, krwPerCm2: L.finishKrwPerCm2 })),
    ).toBe(true);
    expect(ok(finishAt({ baseKrw: L.finishBaseKrw + 1 }))).toBe(false);
    expect(ok(finishAt({ krwPerCm2: L.finishKrwPerCm2 + 1 }))).toBe(false);
    const machineAt = (over: object) => ({
      baseVersion: 'v',
      machineProfiles: [{ code: 'SLA_F4', ...over }],
    });
    expect(
      ok(
        machineAt({
          buildXMm: L.machineBuildMm,
          setupSeconds: L.machineSetupSeconds,
          hourlyRateKrw: L.machineHourlyRateKrw,
        }),
      ),
    ).toBe(true);
    for (const over of [
      { buildZMm: L.machineBuildMm + 1 },
      { setupSeconds: L.machineSetupSeconds + 1 },
      { hourlyRateKrw: L.machineHourlyRateKrw + 1 },
    ]) {
      expect(ok(machineAt(over))).toBe(false);
      expect(
        machinePatchSchema.safeParse({ baseVersion: 'v', ...over }).success,
      ).toBe(false);
    }
    const pricing = (over: object) =>
      settingWriteSchemas.PRICING.safeParse({
        ...base.settings.PRICING,
        ...over,
      }).success;
    expect(
      pricing({
        minimum_order_krw: L.minimumOrderKrw,
        rounding_unit_krw: L.roundingUnitKrw,
      }),
    ).toBe(true);
    expect(pricing({ minimum_order_krw: L.minimumOrderKrw + 1 })).toBe(false);
    expect(pricing({ rounding_unit_krw: L.roundingUnitKrw + 1 })).toBe(false);
    const review = (krw: number) =>
      settingWriteSchemas.REVIEW.safeParse({
        ...base.settings.REVIEW,
        quote_total_krw_gte: krw,
      }).success;
    expect(review(L.reviewQuoteTotalKrw)).toBe(true);
    expect(review(L.reviewQuoteTotalKrw + 1)).toBe(false);

    // 상한보다 큰 값이 저장된 옛 스냅샷도 읽기 형식은 그대로 통과한다 (견적·주문 조회가 깨지지 않게)
    const old = structuredClone(base);
    old.materials[0]!.pricePerCm3Krw = 2_147_483_647;
    old.settings.REVIEW.quote_total_krw_gte = 2_147_483_647;
    expect(policySnapshotSchema.safeParse(old).success).toBe(true);
  });

  it('설정 값은 키별 형식으로 검사한다 (RAG clamp_min ≤ clamp_max)', () => {
    const rag = { ...base.settings.RAG, clamp_min: 2, clamp_max: 1 };
    expect(settingSchemas.RAG.safeParse(rag).success).toBe(false);
    expect(settingSchemas.RAG.safeParse(base.settings.RAG).success).toBe(true);
    const tiers = [
      { min_qty: 1, rate: 1 },
      { min_qty: 1, rate: 0.9 },
    ];
    expect(
      settingSchemas.PRICING.safeParse({
        ...base.settings.PRICING,
        quantity_discounts: tiers,
      }).success,
    ).toBe(false);
  });
});
