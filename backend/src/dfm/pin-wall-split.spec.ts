import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { samplePricingPolicy } from '../../test/support/pricing-policy.sample';
import {
  evaluateMeshAnalysis,
  type DfmAnalysisRecord,
} from './mesh-analysis-adapter';
import { waivesAck } from './dfm-rules';

// S15P31D110-265: 실제 워커(0.2.4)가 기업 더미 미세 핀 SHP-081을 분석한 결과를
// DB 행과 같은 모양으로 옮겨 BE 판정까지 이어 본다. BE 판정 코드는 바꾸지 않았다.
// S15P31D110-441: 같은 파일의 0.2.6 결과(미세 피처 MEASURED)도 같은 방법으로 판정한다.
type WorkerResult = {
  analyzerVersion: string;
  measuredTarget: DfmAnalysisRecord['measuredTarget'];
  repairStatus: DfmAnalysisRecord['repairStatus'];
  outputPath: string | null;
  bboxMm: { x: number; y: number; z: number };
  orientations: {
    code: string;
    bboxMm: { x: number; y: number; z: number };
    overhangRatio: number;
  }[];
  volumeMm3: number;
  surfaceAreaMm2: number;
  overhangRatio: number;
  isWatertight: boolean;
  isManifold: boolean;
  hasSelfIntersection: boolean;
  hasEnclosedCavity: boolean;
  wallThicknessP01Mm: number | null;
  wallLocalMinMm: number | null;
  minFeatureMm: number | null;
  measurementStatus: Record<string, unknown>;
  analysisDiagnostics: {
    pinSplit: {
      state: string | null;
      p01State: string | null;
      minimumPinWidthMm: number | null;
    };
  };
};
const text = (value: number | null) => (value === null ? null : String(value));
const loadSample = (name: string) => {
  const dir = join(__dirname, '../../../docs/ai/samples', name);
  const read = (file: string): unknown =>
    JSON.parse(readFileSync(join(dir, file), 'utf8'));
  const result = read('result.json') as WorkerResult;
  const manifest = read('manifest.json') as {
    expectedOverallDfm: string;
    analyzerVersion: string;
  };
  const row = (patch: Partial<DfmAnalysisRecord> = {}): DfmAnalysisRecord =>
    toRow(result, patch);
  return { result, manifest, row };
};
const toRow = (
  result: WorkerResult,
  patch: Partial<DfmAnalysisRecord>,
): DfmAnalysisRecord => ({
  id: 'analysis-265',
  analysisKey: 'key-265',
  analyzerVersion: result.analyzerVersion,
  settingsHash: 'hash-265',
  unit: 'MM',
  measuredTarget: result.measuredTarget,
  repairStatus: result.repairStatus,
  outputStorageKey: result.outputPath,
  bboxXMm: String(result.bboxMm.x),
  bboxYMm: String(result.bboxMm.y),
  bboxZMm: String(result.bboxMm.z),
  volumeMm3: String(result.volumeMm3),
  surfaceAreaMm2: String(result.surfaceAreaMm2),
  orientations: result.orientations,
  overhangRatio: String(result.overhangRatio),
  isWatertight: result.isWatertight,
  isManifold: result.isManifold,
  hasSelfIntersection: result.hasSelfIntersection,
  wallThicknessP01Mm: text(result.wallThicknessP01Mm),
  wallLocalMinMm: text(result.wallLocalMinMm),
  minFeatureMm: text(result.minFeatureMm),
  hasEnclosedCavity: result.hasEnclosedCavity,
  measurementStatus: result.measurementStatus,
  ...patch,
});
const { result, manifest, row } = loadSample('265-fine-pin');
const item = {
  itemNo: 1,
  materialCode: 'STD_GREY',
  fileId: 'file-265',
  quoteItemId: 'item-265',
  quoteRevisionId: 'revision-265',
};
const rule = (
  evaluated: ReturnType<typeof evaluateMeshAnalysis>,
  code: string,
) => evaluated.checks.find((c) => c.ruleCode === code);

describe('S15P31D110-265 미세 핀 실제 워커 결과 → BE DFM 판정', () => {
  it('양 끝이 붙은 0.3mm 막대를 벽에 남기면 FAIL·검토를 유지한다', () => {
    // AI test_bridge_attached_at_both_ends_stays_a_wall의 측정값을 소비한다.
    const evaluated = evaluateMeshAnalysis(
      samplePricingPolicy,
      item,
      row({ wallThicknessP01Mm: '0.3', wallLocalMinMm: '0.3' }),
    );
    expect(evaluated).toMatchObject({
      verdict: 'FAIL',
      autoQuoteAllowed: false,
      reviewReasons: ['DFM_FAIL'],
    });
  });

  it('핀을 뺀 벽 두께와 미세 피처 미측정으로 정답 WARN·자동 견적이 된다', () => {
    expect(manifest.analyzerVersion).toBe('0.2.4');
    const evaluated = evaluateMeshAnalysis(samplePricingPolicy, item, row());
    expect(evaluated).toMatchObject({
      verdict: manifest.expectedOverallDfm,
      complete: true,
      autoQuoteAllowed: true,
      reviewReasons: [],
    });
    expect(rule(evaluated, 'MIN_WALL')?.verdict).toBe('PASS');
    expect(rule(evaluated, 'MIN_FEATURE')?.verdict).toBe('WARN');
  });

  it('핀을 벽으로 재던 0.2.3 값(0.145mm)이면 FAIL·운영자 검토였다', () => {
    const evaluated = evaluateMeshAnalysis(
      samplePricingPolicy,
      item,
      row({ wallThicknessP01Mm: '0.145', wallLocalMinMm: '0.145' }),
    );
    expect(evaluated).toMatchObject({
      verdict: 'FAIL',
      autoQuoteAllowed: false,
      reviewReasons: ['DFM_FAIL'],
    });
    expect(rule(evaluated, 'MIN_WALL')?.verdict).toBe('FAIL');
  });
});

describe('S15P31D110-331 핀 분리 요약으로 미세 피처 동의 대상을 나눈다 (DFM-11)', () => {
  // 워커가 저장하는 세 값만 (backend/worker results.pin_split)
  const { state, p01State, minimumPinWidthMm } =
    result.analysisDiagnostics.pinSplit;
  const feature = (pinSplit?: Record<string, unknown> | null) =>
    rule(
      evaluateMeshAnalysis(
        samplePricingPolicy,
        item,
        row(pinSplit === undefined ? {} : { pinSplit }),
      ),
      'MIN_FEATURE',
    );

  it('SHP-081 실제 결과(0.145mm 핀)는 WARN·동의·"약 0.2mm 이하"', () => {
    expect([state, p01State]).toEqual(['APPLIED', 'APPLIED']);
    const check = feature({ state, p01State, minimumPinWidthMm });
    expect(check).toMatchObject({
      verdict: 'WARN',
      measured: null,
      pinSplit: 'PIN_BELOW_LIMIT',
    });
    expect(check?.explanation).toContain('약 0.2mm 이하로 가는 부분이 있어요');
    expect(waivesAck(check!)).toBe(false);
  });

  it('굵기를 모르면 숫자 없는 핀 경고·동의', () => {
    const check = feature({ state, p01State, minimumPinWidthMm: null });
    expect(check).toMatchObject({ verdict: 'WARN', pinSplit: 'PIN_UNSIZED' });
    expect(check?.explanation).toBe(
      '가는 핀이 있어요. 굵기를 다 재지 못해 확인이 필요해요.',
    );
    expect(check?.explanation).not.toMatch(/\d/);
    expect(waivesAck(check!)).toBe(false);
  });

  it.each([
    [0.04, '0.1'],
    [0.2, '0.2'],
    [0.201, '0.3'],
    [0.27, '0.3'],
  ])('굵기 %s → 0.1mm 올림 "약 %smm 이하"', (width, shown) => {
    const check = feature({ state, p01State, minimumPinWidthMm: width });
    expect(check?.explanation).toContain(`약 ${shown}mm 이하`);
  });

  // ABANDONED(NO_WALL_LEFT 등)는 핀을 찾았어도 벽 값에 남긴 것이라 '핀 없음'이라고 말하지 않는다
  it.each(['NOT_NEEDED', 'NO_PIN', 'ABANDONED'])(
    '%s: 뺀 핀이 없으면 판정은 WARN 그대로, 안내 문구·동의 제외',
    (localState) => {
      const evaluated = evaluateMeshAnalysis(
        samplePricingPolicy,
        item,
        row({
          pinSplit: {
            state: localState,
            p01State: 'NOT_APPLIED',
            minimumPinWidthMm: null,
          },
        }),
      );
      const check = rule(evaluated, 'MIN_FEATURE');
      expect(evaluated.verdict).toBe('WARN');
      expect(evaluated.warnRuleCodes).toContain('MIN_FEATURE');
      expect(check).toMatchObject({
        verdict: 'WARN',
        pinSplit: 'NO_PIN_REMOVED',
      });
      expect(check?.explanation).toBe(
        '돌출부 두께는 자동으로 재지 못했어요. 가는 부분은 벽 두께 검사에서 함께 확인했어요.',
      );
      expect(waivesAck(check!)).toBe(true);
    },
  );

  it.each([
    ['저장 전 분석', undefined],
    ['null', null],
    [
      '처음 보는 값',
      { state: 'NEW', p01State: 'NOT_APPLIED', minimumPinWidthMm: null },
    ],
  ])('%s → 지금과 같은 미측정 WARN·동의', (_name, pinSplit) => {
    const check = feature(pinSplit);
    expect(check).toMatchObject({ verdict: 'WARN', measured: null });
    expect(check?.pinSplit).toBeUndefined();
    expect(check?.explanation).toContain(
      '자동 검사 범위 밖이라 확인하지 못했어요',
    );
    expect(waivesAck(check!)).toBe(false);
  });

  it('미세 피처가 실패(FAILED)면 핀 분리와 상관없이 지금처럼 미완료', () => {
    const status = result.measurementStatus as {
      minFeatureMm: Record<string, unknown>;
    };
    const evaluated = evaluateMeshAnalysis(
      samplePricingPolicy,
      item,
      row({
        measurementStatus: {
          ...result.measurementStatus,
          minFeatureMm: {
            ...status.minFeatureMm,
            state: 'FAILED',
            reasonCode: 'PIN_FEATURE_EVIDENCE_CONFLICT',
          },
        },
        pinSplit: {
          state: 'NOT_NEEDED',
          p01State: 'NOT_APPLIED',
          minimumPinWidthMm: null,
        },
      }),
    );
    expect(evaluated.complete).toBe(false);
    expect(rule(evaluated, 'MIN_FEATURE')).toBeUndefined();
  });
});

describe('S15P31D110-441 미세 피처 전체 최솟값(0.2.6) → BE DFM 판정', () => {
  const v441 = loadSample('441-fine-pin');
  const measured = (value: string) =>
    v441.row({
      minFeatureMm: value,
      pinSplit: v441.result.analysisDiagnostics.pinSplit,
    });

  it('SHP-081 실제 결과: 핀 폭 0.145mm가 측정값인 MIN_FEATURE WARN·동의, 정답 WARN·자동 견적', () => {
    expect(v441.manifest.analyzerVersion).toBe('0.2.6');
    expect(v441.result.minFeatureMm).toBe(0.145);
    const evaluated = evaluateMeshAnalysis(
      samplePricingPolicy,
      item,
      measured('0.145'),
    );
    expect(evaluated).toMatchObject({
      verdict: v441.manifest.expectedOverallDfm,
      complete: true,
      autoQuoteAllowed: true,
      reviewReasons: [],
      measurementIssues: [],
    });
    expect(rule(evaluated, 'MIN_WALL')?.verdict).toBe('PASS');
    const check = rule(evaluated, 'MIN_FEATURE');
    expect(check).toMatchObject({ verdict: 'WARN', measured: 0.145 });
    // 측정값이 있으면 핀 분리 안내 문구(DFM-11) 대신 일반 규칙이고, 동의를 받는다
    expect(check?.pinSplit).toBeUndefined();
    expect(waivesAck(check!)).toBe(false);
  });

  it.each([
    ['0.299', 'WARN'],
    ['0.3', 'PASS'],
    ['0.301', 'PASS'],
  ])('0.3mm 경계: 측정값 %s → MIN_FEATURE %s', (value, verdict) => {
    const check = rule(
      evaluateMeshAnalysis(samplePricingPolicy, item, measured(value)),
      'MIN_FEATURE',
    );
    expect(check?.verdict).toBe(verdict);
  });

  it('핀 없는 상자(인치 25.4mm)는 미세 피처 PASS로 안내가 사라진다', () => {
    const cube = loadSample('441-v2');
    expect(cube.result.minFeatureMm).toBe(25.4);
    const evaluated = evaluateMeshAnalysis(
      samplePricingPolicy,
      item,
      cube.row(),
    );
    expect(rule(evaluated, 'MIN_FEATURE')).toMatchObject({
      verdict: 'PASS',
      measured: 25.4,
    });
    expect(evaluated.warnRuleCodes).not.toContain('MIN_FEATURE');
  });
});
