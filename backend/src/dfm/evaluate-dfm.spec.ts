import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { samplePricingPolicy } from '../../test/support/pricing-policy.sample';
import {
  dfmAnalysis,
  dfmInput,
  sixOrientations,
} from '../../test/support/dfm.fixture';
import { toSnapshot } from '../db/seed/import-policy';
import { policyFileSchema } from '../db/seed/policy-file';
import {
  policySnapshotSchema,
  type PolicySnapshot,
} from '../policy/policy.schema';
import { calculateLine } from '../pricing/pricing-engine';
import { evaluateDfm } from './evaluate-dfm';
import type { DfmMeasurements } from './dfm.schema';

const policy = samplePricingPolicy;
const run = (patch: Partial<DfmMeasurements> = {}, p = policy) =>
  evaluateDfm(p, dfmInput({ ...dfmAnalysis(), ...patch }));
const check = (result: ReturnType<typeof evaluateDfm>, code: string) =>
  result.checks.find((c) => c.ruleCode === code);

describe('F2-03 DFM 정책·측정 계약', () => {
  it('정상 6규칙·출처·정책 버전을 보존하고 입력을 변경하지 않는다', () => {
    const input = dfmInput();
    const before = JSON.stringify(input);
    const oldPolicy = JSON.stringify(policy);
    const result = evaluateDfm(policy, input);
    expect(result).toMatchObject({
      verdict: 'PASS',
      complete: true,
      canCalculate: true,
      autoQuoteAllowed: true,
      itemNo: 1,
      pricingPolicyVersion: policy.version,
      machineProfileCode: 'SLA_F4',
      warnRuleCodes: [],
      reviewReasons: [],
      source: {
        fileId: 'file-1',
        meshAnalysisId: 'analysis-1',
        quoteRevisionId: null,
        measuredTarget: 'ORIGINAL',
      },
    });
    expect(result.checks).toHaveLength(6);
    expect(new Set(result.checks.map((c) => c.ruleCode)).size).toBe(6);
    expect(
      result.checks.every(
        (c) => c.verdict === 'PASS' && c.explanation.length > 0,
      ),
    ).toBe(true);
    expect(JSON.stringify(input)).toBe(before);
    expect(JSON.stringify(policy)).toBe(oldPolicy);
  });

  it.each([
    ['0.39999999999999999', 'FAIL', 0.4],
    [0.3999, 'FAIL', 0.4],
    [0.4, 'WARN', 0.6],
    [0.4001, 'WARN', 0.6],
    [0.5999, 'WARN', 0.6],
    [0.6, 'PASS', 0.6],
    [0.6001, 'PASS', 0.6],
    [0, 'FAIL', 0.4],
  ])(
    '하위 1%% 두께 %s → %s, 기준값 %s (사전 반올림 없음)',
    (wallThicknessP01Mm, verdict, threshold) => {
      const result = run({ wallThicknessP01Mm });
      expect(check(result, 'MIN_WALL')).toMatchObject({
        verdict,
        threshold,
        unit: 'MM',
        rawMeasured: String(wallThicknessP01Mm),
      });
      expect(result.reviewReasons).toEqual(
        verdict === 'FAIL' ? ['DFM_FAIL'] : [],
      );
    },
  );

  it.each([
    ['STD_GREY', 0.6],
    ['CLEAR', 0.6],
    ['HIGH_TEMP', 0.8],
    ['TOUGH_2000', 0.8],
    ['DURABLE', 0.8],
    ['FLEXIBLE_80A', 1],
  ])('%s의 재질별 WARN 경계 %s를 읽는다', (code, minWallMm) => {
    const p = structuredClone(policy);
    const base = p.materials[0];
    if (!base) throw new Error('fixture 재질 없음');
    const material = { ...base, code, minWallMm };
    p.materials = [material];
    for (const [value, verdict] of [
      [minWallMm - 0.0001, 'WARN'],
      [minWallMm, 'PASS'],
      [minWallMm + 0.0001, 'PASS'],
    ] as const) {
      const input = dfmInput({ ...dfmAnalysis(), wallThicknessP01Mm: value });
      input.materialCode = code;
      expect(check(evaluateDfm(p, input), 'MIN_WALL')?.verdict).toBe(verdict);
    }
  });

  it.each([
    [0.2999, 'WARN'],
    [0.3, 'PASS'],
    [0.3001, 'PASS'],
    [0, 'WARN'],
  ] as const)('돌출부 %smm는 %s', (minFeatureMm, verdict) => {
    expect(check(run({ minFeatureMm }), 'MIN_FEATURE')).toMatchObject({
      verdict,
      threshold: 0.3,
      unit: 'MM',
    });
  });
  it.each([
    [0.29999, 'PASS'],
    [0.3, 'PASS'],
    [0.30001, 'WARN'],
    [1, 'WARN'],
    [0, 'PASS'],
  ] as const)(
    '오버행 %s는 %s (바닥 제외·45도 초과 면적 측정 결과)',
    (ratio, verdict) => {
      expect(
        check(
          evaluateDfm(policy, dfmInput(dfmAnalysis(undefined, ratio))),
          'OVERHANG',
        ),
      ).toMatchObject({ verdict, threshold: 0.3 });
    },
  );
  it.each([false, true])('배출구 없는 공동=%s', (hasEnclosedCavity) => {
    expect(check(run({ hasEnclosedCavity }), 'ENCLOSED_CAVITY')?.verdict).toBe(
      hasEnclosedCavity ? 'WARN' : 'PASS',
    );
  });

  it('수리 성공은 원본 결함을 보존하며 WARN, 수리본 파일이 필요하다', () => {
    const input = {
      isWatertight: false,
      isManifold: false,
      hasSelfIntersection: true,
      repairStatus: 'SUCCEEDED' as const,
      measuredTarget: 'REPAIRED' as const,
      outputStorageKey: 'analyses/repaired.stl',
    };
    expect(run(input)).toMatchObject({
      verdict: 'WARN',
      complete: true,
      warnRuleCodes: ['MESH_ERROR'],
      source: { measuredTarget: 'REPAIRED' },
    });
    expect(run({ ...input, outputStorageKey: null })).toMatchObject({
      verdict: null,
      canCalculate: false,
      incompleteMeasurements: ['outputStorageKey'],
    });
  });
  it('수리 실패는 알려진 FAIL을 보존하고 계산·자동 견적을 막는다', () => {
    const result = run({ repairStatus: 'FAILED', volumeMm3: null });
    expect(result).toMatchObject({
      verdict: 'FAIL',
      canCalculate: false,
      autoQuoteAllowed: false,
      geometry: null,
      reviewReasons: ['ANALYSIS_FAILED', 'DFM_FAIL'],
    });
    expect(check(result, 'MESH_ERROR')?.verdict).toBe('FAIL');
  });
  it.each([
    { isWatertight: false },
    { isManifold: false },
    { hasSelfIntersection: true },
    { repairStatus: 'SUCCEEDED' as const },
    { measuredTarget: 'REPAIRED' as const },
  ])('진단·수리 대상이 일관되지 않으면 PASS로 만들지 않는다: %j', (patch) => {
    expect(run(patch)).toMatchObject({
      verdict: null,
      canCalculate: false,
      autoQuoteAllowed: false,
    });
  });

  it.each([
    'bboxMm',
    'orientations',
    'volumeMm3',
    'surfaceAreaMm2',
    'overhangRatio',
    'isWatertight',
    'isManifold',
  ] as const)(
    '%s 미측정은 0·false·PASS로 대체하지 않고 가격도 막는다',
    (field) => {
      const result = run({ [field]: null });
      expect(result).toMatchObject({
        verdict: null,
        canCalculate: false,
        geometry: null,
        reviewReasons: ['ANALYSIS_FAILED'],
      });
      expect(result.incompleteMeasurements).toContain(field);
    },
  );

  it.each([
    'wallThicknessP01Mm',
    'minFeatureMm',
    'hasEnclosedCavity',
    'hasSelfIntersection',
  ] as const)(
    '제작 검사 측정 %s 미측정은 판정 없이 운영자 확인으로 보내되 가격 형상은 넘긴다',
    (field) => {
      const result = run({ [field]: null });
      // 온전한 메시에서 자기 교차 · 빈 공간을 못 쟀으면 시간 · 면 수 상한이다(복잡한 모델)
      const limited =
        field === 'hasEnclosedCavity' || field === 'hasSelfIntersection';
      expect(result).toMatchObject({
        verdict: null,
        complete: false,
        autoQuoteAllowed: false,
        canCalculate: false,
        reviewReasons: [limited ? 'COMPLEX_MODEL' : 'ANALYSIS_FAILED'],
      });
      expect(result.geometry).toMatchObject({ volumeMm3: '1000' });
      expect(result.incompleteMeasurements).toContain(field);
    },
  );
  it('분석·출처 누락과 부분 FAIL을 구분한다', () => {
    expect(
      evaluateDfm(policy, { ...dfmInput(null), source: null }),
    ).toMatchObject({
      verdict: null,
      complete: false,
      reviewReasons: ['ANALYSIS_FAILED'],
    });
    const result = run({ wallThicknessP01Mm: 0.2, minFeatureMm: null });
    expect(result).toMatchObject({
      verdict: 'FAIL',
      complete: false,
      reviewReasons: ['ANALYSIS_FAILED', 'DFM_FAIL'],
    });
  });
  it('INCH 측정은 다시 환산하지 않고 mm 출력 파일을 요구한다', () => {
    const input = dfmInput();
    if (!input.source || !input.analysis) throw new Error('fixture 없음');
    input.source.unit = 'INCH';
    expect(evaluateDfm(policy, input).incompleteMeasurements).toContain(
      'outputStorageKey',
    );
    input.analysis.outputStorageKey = 'analyses/mm.stl';
    expect(evaluateDfm(policy, input)).toMatchObject({
      verdict: 'PASS',
      selectedOrientation: { bboxMm: { x: 40, y: 20, z: 30 } },
    });
  });

  it.each([
    { wallThicknessP01Mm: -1 },
    { minFeatureMm: Number.NaN },
    { volumeMm3: Infinity },
    { wallThicknessP01Mm: '' },
    { overhangRatio: 1.01 },
    { minFeatureMm: 'NaN' },
    { volumeMm3: 0 },
    { bboxMm: { x: 0, y: 20, z: 30 } },
  ])('비정상 측정값 %j를 거절한다', (patch) => {
    expect(() => run(patch)).toThrow();
  });
  it('여섯 방향 누락·중복은 거절하고, 원본 수치가 다르면 판정을 보류한다', () => {
    expect(() =>
      run({ orientations: sixOrientations().slice(0, 5) }),
    ).toThrow();
    const duplicate = sixOrientations();
    const first = duplicate[0];
    if (!first) throw new Error('fixture 방향 없음');
    duplicate[1] = first;
    expect(() => run({ orientations: duplicate })).toThrow();
    const mixed = sixOrientations();
    const original = mixed[0];
    if (!original) throw new Error('fixture 방향 없음');
    original.overhangRatio = 0.9;
    expect(run({ orientations: mixed })).toMatchObject({
      verdict: null,
      incompleteMeasurements: [
        'originalOrientationMismatch',
        'selectedOrientation.overhangRatio',
      ],
    });
  });
  it('존재하지 않는 재질·활성 기본 장비 없음·잘못된 정책은 중단한다', () => {
    expect(() =>
      evaluateDfm(policy, { ...dfmInput(), materialCode: 'UNKNOWN' }),
    ).toThrow();
    const p = structuredClone(policy);
    const machine = p.machineProfiles[0];
    if (!machine) throw new Error('fixture 장비 없음');
    machine.active = false;
    expect(() => run({}, p)).toThrow();
    p.settings.DFM.overhang_warn_ratio = 1.1;
    expect(() => run({}, p)).toThrow();
  });
  it('전역 FAIL·돌출부·오버행 기준을 현재 정책에서 각각 읽는다', () => {
    const p = structuredClone(policy);
    p.settings.DFM = {
      min_wall_fail_mm: 0.5,
      min_feature_warn_mm: 0.4,
      overhang_warn_ratio: 0.5,
    };
    const a = {
      ...dfmAnalysis(undefined, 0.4),
      wallThicknessP01Mm: 0.45,
      minFeatureMm: 0.35,
    };
    const result = evaluateDfm(p, dfmInput(a));
    expect(check(result, 'MIN_WALL')).toMatchObject({
      verdict: 'FAIL',
      threshold: 0.5,
    });
    expect(check(result, 'MIN_FEATURE')).toMatchObject({
      verdict: 'WARN',
      threshold: 0.4,
    });
    expect(check(result, 'OVERHANG')).toMatchObject({
      verdict: 'PASS',
      threshold: 0.5,
    });
  });
  it('다른 형상의 방향별 bbox가 섞여 있으면 자동 판정에 사용하지 않는다', () => {
    const orientations = sixOrientations();
    const candidate = orientations.find((o) => o.code === 'ROT_Y_90');
    if (!candidate) throw new Error('fixture 없음');
    candidate.bboxMm = { x: 1, y: 1, z: 1 };
    const result = run({ orientations });
    expect(result).toMatchObject({
      complete: false,
      canCalculate: false,
      autoQuoteAllowed: false,
      verdict: null,
      reviewReasons: ['ANALYSIS_FAILED'],
    });
    expect(result.incompleteMeasurements).toContain(
      'orientationDimensionsMismatch',
    );
  });
  it('정책·재질 변경은 새 결과에만 적용하고 과거 평가를 변경하지 않는다', () => {
    const first = run({ wallThicknessP01Mm: 0.7 });
    const p = structuredClone(policy);
    p.version = 'next';
    const material = p.materials[0];
    if (!material) throw new Error('fixture 재질 없음');
    material.minWallMm = 0.8;
    const next = run({ wallThicknessP01Mm: 0.7 }, p);
    expect(first).toMatchObject({
      verdict: 'PASS',
      pricingPolicyVersion: policy.version,
    });
    expect(next).toMatchObject({
      verdict: 'WARN',
      pricingPolicyVersion: 'next',
    });
  });
});

describe('BUILD_VOLUME와 금액 엔진의 동일 방향·회전 후 Z·서포트 비용', () => {
  it.each([
    [{ x: 200, y: 125, z: 210 }, 'PASS', 'ORIGINAL'],
    [{ x: 125, y: 200, z: 210 }, 'PASS', 'ORIGINAL'],
    [{ x: 200.001, y: 125, z: 210 }, 'FAIL', 'ORIGINAL'],
    [{ x: 150, y: 200, z: 50 }, 'WARN', 'X_UP'],
    [{ x: 150, y: 150, z: 50 }, 'WARN', 'X_UP'],
    [{ x: 300, y: 300, z: 300 }, 'FAIL', 'ORIGINAL'],
  ] as const)('bbox %j → %s / %s', (bbox, verdict, orientation) => {
    const result = evaluateDfm(policy, dfmInput(dfmAnalysis(bbox)));
    expect(check(result, 'BUILD_VOLUME')?.verdict).toBe(verdict);
    expect(result.selectedOrientation?.code).toBe(orientation);
    if (!result.geometry || !result.verdict)
      throw new Error('완전한 평가 없음');
    const line = calculateLine(policy, '2026-10-23', {
      itemNo: 1,
      geometry: result.geometry,
      materialCode: 'STD_GREY',
      quantity: 1,
      finishCodes: [],
      dfmVerdict: result.verdict,
      ragMatches: [],
    });
    expect(line.orientation).toBe(orientation);
    expect(line.buildVolume).toBe(verdict);
    expect(line.printZMm).toBe(result.selectedOrientation?.bboxMm.z);
  });
  it('실제 선택한 방향의 오버행을 DFM과 후처리 비용에 함께 적용한다', () => {
    const a = dfmAnalysis({ x: 150, y: 200, z: 50 });
    if (!a.orientations) throw new Error('fixture 없음');
    const selected = a.orientations.find((o) => o.code === 'ROT_Y_90');
    const alternative = a.orientations.find((o) => o.code === 'ROT_Y_270');
    if (!selected || !alternative) throw new Error('fixture 방향 없음');
    selected.overhangRatio = 0.9;
    alternative.overhangRatio = 0.01; // 같은 높이라도 오버행 최소값으로 방향을 바꾸지 않는다.
    const result = evaluateDfm(policy, dfmInput(a));
    expect(check(result, 'OVERHANG')?.verdict).toBe('WARN');
    expect(result.selectedOrientation?.measurementCode).toBe('ROT_Y_90');
    if (!result.geometry || !result.verdict)
      throw new Error('완전한 평가 없음');
    const input = {
      itemNo: 1,
      geometry: result.geometry,
      materialCode: 'STD_GREY',
      quantity: 1,
      finishCodes: [],
      dfmVerdict: result.verdict,
      ragMatches: [],
    };
    const rotated = calculateLine(policy, '2026-10-23', input);
    const { orientations, ...legacyGeometry } = input.geometry;
    expect(orientations).toHaveLength(6);
    const legacy = calculateLine(policy, '2026-10-23', {
      ...input,
      geometry: legacyGeometry,
    });
    expect(rotated.finishCost).toBe(171);
    expect(legacy.finishCost).toBe(99);
    expect(
      evaluateDfm(
        policy,
        dfmInput({ ...a, orientations: [...a.orientations].reverse() }),
      ).selectedOrientation,
    ).toEqual(result.selectedOrientation);
  });
});

type DesignCase = {
  shapeId: string;
  category: string;
  materialCode: string;
  expected: string;
  bbox: { x: number; y: number; z: number };
  volumeMm3: number | null;
  surfaceAreaMm2: number | null;
  overhangRatio: number | null;
  isWatertight: boolean;
  wallMm: number | null;
  featureMm: number | null;
};
const designs = JSON.parse(
  readFileSync(
    join(__dirname, '../../test/fixtures/dfm-design-cases.json'),
    'utf8',
  ),
) as { cases: DesignCase[] };
const policyFile: unknown = JSON.parse(
  readFileSync(
    join(__dirname, '../../test/fixtures/dfm-pricing-policy.json'),
    'utf8',
  ),
);
const dummyPolicy: PolicySnapshot = policySnapshotSchema.parse(
  toSnapshot(policyFileSchema.parse(policyFile)),
);

describe('기업 더미 100종 설계 라벨 회귀 — 실제 STL 측정·정확도 시험 아님', () => {
  it.each(designs.cases)('$shapeId / $category / $expected', (row) => {
    // 명시된 설계값 외의 항목은 정상이라는 독립된 합성 시나리오다. 운영 코드의 null 처리와 다르다.
    const a = {
      ...dfmAnalysis(row.bbox, row.overhangRatio ?? 0.1),
      volumeMm3: row.volumeMm3 ?? 1000,
      surfaceAreaMm2: row.surfaceAreaMm2 ?? 600,
      wallThicknessP01Mm: row.wallMm ?? 1.2,
      minFeatureMm: row.featureMm ?? 1,
      hasEnclosedCavity: row.category === 'dfm_sealed_cavity',
      isWatertight: row.isWatertight,
    };
    if (!row.isWatertight) {
      a.repairStatus = 'SUCCEEDED';
      a.measuredTarget = 'REPAIRED';
      a.outputStorageKey = 'fixture/repaired.stl';
    }
    const input = dfmInput(a);
    input.materialCode = row.materialCode;
    const result = evaluateDfm(dummyPolicy, input);
    expect(result.complete).toBe(true);
    expect(result.verdict).toBe(row.expected);
  });
  it('정답 라벨의 분포는 PASS72·WARN20·FAIL8이다', () => {
    expect(designs.cases).toHaveLength(100);
    expect(
      ['PASS', 'WARN', 'FAIL'].map(
        (v) => designs.cases.filter((r) => r.expected === v).length,
      ),
    ).toEqual([72, 20, 8]);
  });
});

describe('evaluateDfm 경계 (특성 시험)', () => {
  it('재질 오류가 장비 오류보다 먼저고, 각각 정해진 예외를 낸다', () => {
    const noMachine = structuredClone(policy);
    for (const machine of noMachine.machineProfiles) machine.active = false;
    const unknown = { ...dfmInput(), materialCode: 'UNKNOWN' };
    for (const p of [policy, noMachine])
      expect(() => evaluateDfm(p, unknown)).toThrow(
        expect.objectContaining({
          status: 400,
          code: 'VALIDATION_FAILED',
          message: '선택할 수 없는 재질입니다',
          details: { itemNo: 1 },
        }) as Error,
      );
    expect(() => evaluateDfm(noMachine, dfmInput())).toThrow(
      '정책에 활성 기본 장비가 없습니다.',
    );
  });

  it('분석 없이 출처만 있으면 출처의 측정 대상은 null, 나머지는 비운 결과', () => {
    const result = evaluateDfm(policy, dfmInput(null));
    expect(result).toMatchObject({
      itemNo: 1,
      materialCode: 'STD_GREY',
      source: { fileId: 'file-1', measuredTarget: null },
      verdict: null,
      complete: false,
      canCalculate: false,
      autoQuoteAllowed: false,
      checks: [],
      warnRuleCodes: [],
      reviewReasons: ['ANALYSIS_FAILED'],
      incompleteMeasurements: ['analysis'],
      measurementIssues: [],
      selectedOrientation: null,
      geometry: null,
    });
  });
});

describe('DFM 검증 끄기 (관리자 마스터 모드 스위치)', () => {
  const off = (patch: Partial<DfmMeasurements> = {}) =>
    evaluateDfm(policy, dfmInput({ ...dfmAnalysis(), ...patch }), {
      dfmCheckEnabled: false,
    });
  const RULES = [
    'MESH_ERROR',
    'BUILD_VOLUME',
    'MIN_WALL',
    'MIN_FEATURE',
    'ENCLOSED_CAVITY',
    'OVERHANG',
  ];
  const passedAll = {
    verdict: 'PASS',
    complete: true,
    canCalculate: true,
    autoQuoteAllowed: true,
    warnRuleCodes: [],
    reviewReasons: [],
    incompleteMeasurements: [],
    measurementIssues: [],
  };

  it('켜짐(기본값)과 dfmCheckEnabled: true는 지금 판정과 같다', () => {
    const patch = {
      wallThicknessP01Mm: 0.45,
      overhangRatio: 0.45,
      orientations: sixOrientations(undefined, 0.45),
    };
    const on = evaluateDfm(policy, dfmInput({ ...dfmAnalysis(), ...patch }), {
      dfmCheckEnabled: true,
    });
    expect(on).toEqual(run(patch));
    expect(on.verdict).toBe('WARN');
  });

  it('경고(벽 · 돌출부 · 오버행)를 모두 PASS로 보이고 동의 · 안내 표시를 없앤다', () => {
    const result = off({
      wallThicknessP01Mm: 0.45,
      minFeatureMm: 0.2,
      overhangRatio: 0.45,
      orientations: sixOrientations(undefined, 0.45),
    });
    expect(result).toMatchObject(passedAll);
    expect(result.checks.map((c) => [c.ruleCode, c.verdict])).toEqual(
      RULES.map((rule) => [rule, 'PASS']),
    );
    for (const c of result.checks) {
      expect(c).not.toHaveProperty('pinSplit');
      expect(c).not.toHaveProperty('wallNotice');
      // 측정값과 기준을 함께 보이면 '0.45mm · 기준 0.6mm 통과'처럼 앞뒤가 맞지 않는다
      expect(c).toMatchObject({ measured: null, threshold: null });
    }
    expect(result.geometry).not.toBeNull();
  });

  it('장비 크기 초과 · 벽 FAIL도 PASS로 보이고 제작 검사 실패 검토(DFM_FAIL)를 만들지 않는다', () => {
    const bbox = { x: 480, y: 460, z: 470 };
    const result = off({
      bboxMm: bbox,
      orientations: sixOrientations(bbox),
      wallThicknessP01Mm: 0.1,
    });
    expect(
      run({ bboxMm: bbox, orientations: sixOrientations(bbox) }),
    ).toMatchObject({
      verdict: 'FAIL',
      reviewReasons: ['DFM_FAIL'],
    });
    expect(result).toMatchObject(passedAll);
    expect(result.selectedOrientation).not.toBeNull();
  });

  it('제작 검사 측정만 빠졌으면 금액을 낼 수 있어 PASS로 계산한다', () => {
    expect(
      off({
        wallThicknessP01Mm: null,
        minFeatureMm: null,
        hasEnclosedCavity: null,
      }),
    ).toMatchObject(passedAll);
  });

  it('금액을 낼 수 없는 품목(형상 미측정 · 수리 실패 · 분석 없음)은 지금처럼 운영자 확인으로 보낸다', () => {
    for (const result of [
      off({ volumeMm3: null }),
      off({ repairStatus: 'FAILED', volumeMm3: null }),
      evaluateDfm(policy, dfmInput(null), { dfmCheckEnabled: false }),
    ]) {
      expect(result).toMatchObject({
        verdict: null,
        complete: false,
        canCalculate: false,
        autoQuoteAllowed: false,
        warnRuleCodes: [],
        reviewReasons: ['ANALYSIS_FAILED'],
        geometry: null,
      });
      expect(result.checks.every((c) => c.verdict === 'PASS')).toBe(true);
    }
  });
});
