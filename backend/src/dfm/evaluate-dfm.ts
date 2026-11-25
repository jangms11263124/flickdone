import { HttpStatus } from '@nestjs/common';
import Decimal from 'decimal.js';
import { z } from 'zod';
import { ApiError } from '../common/api-error';
import {
  policySnapshotSchema,
  type PolicySnapshot,
} from '../policy/policy.schema';
import {
  chooseBuildOrientation,
  OrientationDimensionsMismatchError,
} from './build-orientation';
import {
  checkResult,
  checkMinWall,
  checkMinWallNotice,
  checkMinFeature,
  checkUnmeasuredFeature,
  checkVerifiedFeatureAbsence,
  checkOverhang,
  checkCavity,
  type DfmCheck,
  type DfmVerdict,
} from './dfm-rules';
import { isResourceLimit } from './complex-model';
import { dfmMeasurementsSchema, dfmSourceSchema } from './dfm.schema';
import type { DfmEvaluationOptions } from './measurement-status.schema';
import { assessMinFeature } from './min-feature-measurement';
import { assessPinSplit, pinSplitLimit } from './pin-split';
import { VERIFIED_FEATURE_PROFILES } from './verified-feature-profiles';
import { assessWallLocal } from './wall-local-measurement';

const inputSchema = z.object({
  itemNo: z.int().positive(),
  materialCode: z.string().min(1),
  source: dfmSourceSchema.nullable(),
  analysis: dfmMeasurementsSchema.nullable(),
});
export type DfmInput = z.input<typeof inputSchema>;
type Analysis = z.infer<typeof dfmMeasurementsSchema>;
type Selection = ReturnType<typeof chooseBuildOrientation>;
/** 측정 상태에서 읽은 판정 조건 */
type StatusFacts = {
  featureAbsenceVerified: boolean;
  featureNotRun: boolean;
  wallComplete: boolean;
};
const VERDICT_RANK: Record<DfmVerdict, number> = { PASS: 0, WARN: 1, FAIL: 2 };

function meshCheck(a: Analysis, missing: Set<string>) {
  if (a.repairStatus === 'FAILED')
    return checkResult(
      'MESH_ERROR',
      'FAIL',
      '원본 파일의 오류를 자동으로 고치지 못했어요. 파일 보완과 운영자 확인이 필요해요.',
    );
  for (const name of [
    'isWatertight',
    'isManifold',
    'hasSelfIntersection',
  ] as const)
    if (a[name] === null) missing.add(name);
  if (a.repairStatus === 'SUCCEEDED') {
    if (a.measuredTarget !== 'REPAIRED') missing.add('measuredTarget');
    return checkResult(
      'MESH_ERROR',
      'WARN',
      '원본 파일의 오류를 자동으로 고쳤어요. 고친 형상과 출력 파일을 확인해 주세요.',
    );
  }
  if (a.measuredTarget !== 'ORIGINAL') missing.add('measuredTarget');
  if (
    a.isWatertight !== true ||
    a.isManifold !== true ||
    a.hasSelfIntersection !== false
  ) {
    missing.add('meshRepairVerification');
    return null;
  }
  return checkResult(
    'MESH_ERROR',
    'PASS',
    '원본 파일의 형상 검사(열린 구멍·잘못 이어진 면·서로 교차하는 면)를 통과했어요.',
  );
}

function buildCheck(selection: Selection) {
  const descriptions = {
    PASS: '원본 방향으로 장비 크기 안에 들어가요.',
    WARN: '원본 방향은 장비 크기를 넘어요. 권장 방향으로 회전해 출력하는 방법을 확인해 주세요.',
    FAIL: '반듯하게 눕히거나 세워 검사한 6가지 방향 모두 장비 크기를 넘어요. 분할 출력 등 가능한 방법을 운영자가 검토해야 해요.',
  };
  return checkResult(
    'BUILD_VOLUME',
    selection.buildVolume,
    descriptions[selection.buildVolume],
  );
}

/**
 * MIN_WALL은 min(P01, 인정 국소값)으로 판정한다. v1·상태 없는 행은 국소값이 없어 P01만 쓴다.
 * 국소 측정이 미완료면 P01로 완료 판정을 대신하지 않고 확인한 FAIL만 남긴다 (108 BE 회신)
 */
function minWallCheck(
  a: Analysis,
  limits: PolicySnapshot['settings']['DFM'],
  materialWall: number,
  wallComplete: boolean,
  missing: Set<string>,
) {
  if (a.wallThicknessP01Mm === null) missing.add('wallThicknessP01Mm');
  const values = [a.wallThicknessP01Mm, a.wallLocalMinMm ?? null].filter(
    (v): v is Decimal => v !== null,
  );
  if (!values.length) return null;
  const check = checkMinWall(
    Decimal.min(...values),
    new Decimal(limits.min_wall_fail_mm),
    new Decimal(materialWall),
  );
  const complete = wallComplete && a.wallThicknessP01Mm !== null;
  return complete || check.verdict === 'FAIL' ? check : null;
}

/**
 * 인정 벽 두께가 PASS인데 제외 관측(마주 보지 않는 면까지의 짧은 거리)을 넣으면 판정이 나빠지면
 * MIN_WALL을 동의 없는 안내(WARN, 고객 화면 '안내')로 바꾼다. 검토 사유(MIN_WALL_UNCERTAIN)는 더 이상 만들지 않는다.
 * 실측(공식 100 · 공개 142 · 합성 119 · Dev 검토 11건)에서 이런 곳은 모두 몸통 겉면의 주름 · 모서리 · 뾰족한 끝이었고
 * 얇은 영역 폭이 0.2mm 안팎이라 운영자 검토가 거짓 경보였다. 이미 WARN · FAIL이면 인정값 판정이 먼저 알리므로 그대로 둔다
 */
function applyWallNotice(
  checks: DfmCheck[],
  excludedMm: number | null,
  policy: PolicySnapshot,
  materialWall: number,
) {
  const index = checks.findIndex((c) => c.ruleCode === 'MIN_WALL');
  const wall = checks[index];
  if (excludedMm === null || wall?.verdict !== 'PASS' || !wall.rawMeasured)
    return;
  const unfiltered = checkMinWall(
    Decimal.min(wall.rawMeasured, excludedMm),
    new Decimal(policy.settings.DFM.min_wall_fail_mm),
    new Decimal(materialWall),
  );
  if (VERDICT_RANK[unfiltered.verdict] > VERDICT_RANK[wall.verdict])
    checks[index] = checkMinWallNotice(
      new Decimal(wall.rawMeasured),
      new Decimal(materialWall),
    );
}

function scalarChecks(
  a: Analysis,
  policy: PolicySnapshot,
  materialWall: number,
  selection: Selection | null,
  missing: Set<string>,
  facts: StatusFacts,
) {
  const checks: DfmCheck[] = [];
  const limits = policy.settings.DFM;
  const wall = minWallCheck(
    a,
    limits,
    materialWall,
    facts.wallComplete,
    missing,
  );
  if (wall) checks.push(wall);
  if (facts.featureAbsenceVerified)
    checks.push(
      checkVerifiedFeatureAbsence(new Decimal(limits.min_feature_warn_mm)),
    );
  else if (facts.featureNotRun) {
    const limit = new Decimal(limits.min_feature_warn_mm);
    checks.push(
      checkUnmeasuredFeature(limit, assessPinSplit(a.pinSplit, limit)),
    );
  } else if (a.minFeatureMm === null) missing.add('minFeatureMm');
  else
    checks.push(
      checkMinFeature(a.minFeatureMm, new Decimal(limits.min_feature_warn_mm)),
    );
  if (a.hasEnclosedCavity === null) missing.add('hasEnclosedCavity');
  else checks.push(checkCavity(a.hasEnclosedCavity));
  if (selection?.overhangRatio === undefined)
    missing.add('selectedOrientation.overhangRatio');
  else
    checks.push(
      checkOverhang(
        new Decimal(selection.overhangRatio),
        new Decimal(limits.overhang_warn_ratio),
      ),
    );
  return checks;
}

/** 원본 수치가 서로 다른 결과와 섞이지 않도록 원본 후보와 bbox·오버행을 확인한다. */
function selectOrientation(
  a: Analysis,
  machine: PolicySnapshot['machineProfiles'][number],
  missing: Set<string>,
) {
  if (!a.bboxMm) missing.add('bboxMm');
  if (!a.orientations) missing.add('orientations');
  if (a.overhangRatio === null) missing.add('overhangRatio');
  if (!a.bboxMm || !a.orientations || a.overhangRatio === null) return null;
  const original = a.orientations.find((o) => o.code === 'ORIGINAL');
  if (
    !original ||
    !['x', 'y', 'z'].every((axis) => {
      const key = axis as keyof typeof original.bboxMm;
      return original.bboxMm[key].eq(a.bboxMm![key]);
    }) ||
    !original.overhangRatio.eq(a.overhangRatio)
  ) {
    missing.add('originalOrientationMismatch');
    return null;
  }
  try {
    return chooseBuildOrientation(
      a.bboxMm,
      machine,
      a.orientations.map((o) => ({
        code: o.code,
        bboxMm: {
          x: o.bboxMm.x.toFixed(),
          y: o.bboxMm.y.toFixed(),
          z: o.bboxMm.z.toFixed(),
        },
        overhangRatio: o.overhangRatio.toFixed(),
      })),
    );
  } catch (error) {
    if (!(error instanceof OrientationDimensionsMismatchError)) throw error;
    missing.add('orientationDimensionsMismatch');
    return null;
  }
}

function aggregate(checks: DfmCheck[], complete: boolean): DfmVerdict | null {
  if (checks.some((c) => c.verdict === 'FAIL')) return 'FAIL';
  if (!complete) return null;
  return checks.some((c) => c.verdict === 'WARN') ? 'WARN' : 'PASS';
}

/**
 * 시간 · 메모리 상한으로 끝까지 재지 못한 측정 (COMPLEX_MODEL, docs/ai/complex-model-review.md).
 * - incomplete: 판정을 보류하게 만든 상한(국소 벽 · 미세 피처 상태 사유, 자기 교차 · 닫힌 빈 공간 미확인)
 * - extra: 판정은 그대로 두는 상한(미세 피처 NOT_RUN 시간 상한, 핀 분리 포기)
 * 메시를 수리하지 못했거나 열린 · 교차 메시라 못 잰 것은 복잡한 모델이 아니다(MESH_ERROR가 판정한다)
 */
function resourceLimits(
  a: Analysis,
  issues: readonly { reasonCode: string | null }[],
  featureNotRunReason: string | null | undefined,
) {
  if (a.repairStatus === 'FAILED') return { incomplete: false, extra: false };
  const validMesh =
    a.isWatertight === true &&
    a.isManifold === true &&
    a.hasSelfIntersection !== true;
  const incomplete =
    issues.some((issue) => isResourceLimit(issue.reasonCode)) ||
    // 워커는 닫힌 다양체일 때만 자기 교차 미확인을 저장한다(검사 상한)
    (validMesh && a.hasSelfIntersection === null) ||
    // 빈 공간 사유는 DB에 없다. 온전한 메시에서 못 쟀으면 시간 · 면 수 상한으로 본다
    (validMesh && a.hasEnclosedCavity === null);
  const extra =
    isResourceLimit(featureNotRunReason) || pinSplitLimit(a.pinSplit) !== null;
  return { incomplete, extra };
}

/** 제작 검사 측정이 빠진 것뿐인지(가격 형상은 온전함). 형상·출력 파일·방향 누락은 가격도 막는다 */
const INSPECTION_MEASUREMENTS = new Set([
  'wallThicknessP01Mm',
  'minFeatureMm',
  'hasEnclosedCavity',
]);
function inspectionOnly(name: string, a: Analysis) {
  if (INSPECTION_MEASUREMENTS.has(name)) return true;
  if (name.startsWith('measurementStatus.')) return true;
  // 닫힌 다양체인데 자기 교차 검사만 끝내지 못한 경우: 부피는 쓰고 운영자가 확인한다
  return (
    (name === 'hasSelfIntersection' || name === 'meshRepairVerification') &&
    a.isWatertight === true &&
    a.isManifold === true &&
    a.hasSelfIntersection === null
  );
}

function pricingGeometry(a: Analysis, ready: boolean) {
  if (
    !ready ||
    !a.bboxMm ||
    !a.volumeMm3 ||
    !a.surfaceAreaMm2 ||
    a.overhangRatio === null ||
    !a.orientations
  )
    return null;
  return {
    bboxXMm: a.bboxMm.x.toString(),
    bboxYMm: a.bboxMm.y.toString(),
    bboxZMm: a.bboxMm.z.toString(),
    volumeMm3: a.volumeMm3.toString(),
    surfaceAreaMm2: a.surfaceAreaMm2.toString(),
    overhangRatio: a.overhangRatio.toString(),
    orientations: a.orientations.map((o) => ({
      code: o.code,
      bboxMm: {
        x: o.bboxMm.x.toFixed(),
        y: o.bboxMm.y.toFixed(),
        z: o.bboxMm.z.toFixed(),
      },
      overhangRatio: o.overhangRatio.toFixed(),
    })),
  };
}

function inspectAnalysis(
  analysis: Analysis,
  source: z.infer<typeof dfmSourceSchema> | null,
  policy: PolicySnapshot,
  material: PolicySnapshot['materials'][number],
  machine: PolicySnapshot['machineProfiles'][number],
  missing: Set<string>,
  facts: StatusFacts,
) {
  const checks: DfmCheck[] = [];
  let selection: Selection | null = null;
  const mesh = meshCheck(analysis, missing);
  if (mesh) checks.push(mesh);
  if (analysis.volumeMm3 === null) missing.add('volumeMm3');
  if (analysis.surfaceAreaMm2 === null) missing.add('surfaceAreaMm2');
  if (
    (source?.unit === 'INCH' || analysis.repairStatus === 'SUCCEEDED') &&
    !analysis.outputStorageKey
  )
    missing.add('outputStorageKey');
  selection = selectOrientation(analysis, machine, missing);
  if (selection) checks.push(buildCheck(selection));
  checks.push(
    ...scalarChecks(
      analysis,
      policy,
      material.minWallMm,
      selection,
      missing,
      facts,
    ),
  );
  return { checks, selection };
}

function parseMeasurementInput(
  input: DfmInput,
  options?: DfmEvaluationOptions,
) {
  const { analysis } = input;
  if (!analysis)
    return { parsed: inputSchema.parse(input), feature: null, wall: null };
  const feature = assessMinFeature(
    analysis.minFeatureMm,
    analysis.measurementStatus,
    input.source,
    // 견적·조정 경로는 목록을 넘기지 않는다 → 승인 목록을 여기 한 곳에서 쓴다 (DFM-09)
    options?.verifiedFeatureProfiles ?? VERIFIED_FEATURE_PROFILES,
  );
  const wall = assessWallLocal(
    analysis.wallLocalMinMm ?? null,
    analysis.measurementStatus,
  );
  const normalized = {
    ...input,
    analysis: {
      ...analysis,
      minFeatureMm: feature.value,
      wallLocalMinMm: wall.value,
    },
  };
  return { parsed: inputSchema.parse(normalized), feature, wall };
}

/** 고른 재질과 기본 장비(둘 다 활성). 재질 오류를 장비 오류보다 먼저 낸다 */
function activeMaterialAndMachine(
  policy: PolicySnapshot,
  materialCode: string,
  itemNo: number,
) {
  const material = policy.materials.find(
    (m) => m.active && m.code === materialCode,
  );
  const machine = policy.machineProfiles.find(
    (m) => m.active && m.code === policy.settings.PRICING.default_machine_code,
  );
  if (!material)
    throw new ApiError(
      HttpStatus.BAD_REQUEST,
      'VALIDATION_FAILED',
      '선택할 수 없는 재질입니다',
      { itemNo },
    );
  if (!machine) throw new Error('정책에 활성 기본 장비가 없습니다.');
  return { material, machine };
}

type DfmReviewReason = 'ANALYSIS_FAILED' | 'COMPLEX_MODEL' | 'DFM_FAIL';
/** 판정 결과 중 DFM 검증을 끄면 바뀌는 값 */
type Judgement<Issue> = {
  verdict: DfmVerdict | null;
  complete: boolean;
  canCalculate: boolean;
  autoQuoteAllowed: boolean;
  checks: DfmCheck[];
  warnRuleCodes: DfmCheck['ruleCode'][];
  reviewReasons: DfmReviewReason[];
  incompleteMeasurements: string[];
  measurementIssues: Issue[];
};

/** 화면 순서와 같은 제작 검사 6개 (inspectAnalysis가 넣는 순서) */
const DFM_RULES: DfmCheck['ruleCode'][] = [
  'MESH_ERROR',
  'BUILD_VOLUME',
  'MIN_WALL',
  'MIN_FEATURE',
  'ENCLOSED_CAVITY',
  'OVERHANG',
];
const SKIPPED_EXPLANATION =
  '운영 설정으로 자동 제작 검사를 생략해 통과로 표시했어요.';

/**
 * DFM 검증을 끈 판정 (관리자 마스터 모드의 DFM 검증 스위치). 제작 검사 6개를 측정값 없이 PASS로 보이고
 * 경고 · 안내 · 동의 · 제작 검사 실패 검토를 없앤다. 금액을 계산할 형상(부피 · 크기 · 면적 · 방향)이 없거나
 * 메시를 고치지 못한 품목은 PASS로 보여도 금액을 낼 수 없으므로 지금처럼 운영자 확인으로 보낸다
 */
function withoutDfmChecks<Issue>(
  judged: Judgement<Issue>,
  pricingReady: boolean,
): Judgement<Issue> {
  const checks = DFM_RULES.map((rule) =>
    checkResult(rule, 'PASS', SKIPPED_EXPLANATION),
  );
  if (!pricingReady)
    return {
      ...judged,
      verdict: null,
      complete: false,
      canCalculate: false,
      autoQuoteAllowed: false,
      checks,
      warnRuleCodes: [],
      reviewReasons: judged.reviewReasons.filter(
        (reason) => reason !== 'DFM_FAIL',
      ),
    };
  return {
    verdict: 'PASS',
    complete: true,
    canCalculate: true,
    autoQuoteAllowed: true,
    checks,
    warnRuleCodes: [],
    reviewReasons: [],
    incompleteMeasurements: [],
    measurementIssues: [],
  };
}

/** 운영자 확인 사유. 순서: 측정 실패 → 복잡한 모델 → 제작 검사 실패 */
function dfmReviewReasons(
  complete: boolean,
  limitIncomplete: boolean,
  complexModel: boolean,
  verdict: DfmVerdict | null,
) {
  const reviewReasons: DfmReviewReason[] = [];
  if (!complete && !limitIncomplete) reviewReasons.push('ANALYSIS_FAILED');
  if (complexModel) reviewReasons.push('COMPLEX_MODEL');
  if (verdict === 'FAIL') reviewReasons.push('DFM_FAIL');
  return reviewReasons;
}

/**
 * F2-03. 검증된 측정과 불변 정책 스냅샷으로 판정하는 순수 함수.
 * 고객이 보낸 측정값을 받는 공개 API가 아니다. 소유·작업·파일 관계는 호출 계층에서 확인한다.
 * 미측정은 판정 enum에 추가하지 않고 complete=false / verdict=null로 보류한다.
 */
export function evaluateDfm(
  policyInput: PolicySnapshot,
  input: DfmInput,
  options?: DfmEvaluationOptions,
) {
  const policy = policySnapshotSchema.parse(policyInput);
  const { parsed, feature, wall } = parseMeasurementInput(input, options);
  const { itemNo, materialCode, source, analysis } = parsed;
  const { material, machine } = activeMaterialAndMachine(
    policy,
    materialCode,
    itemNo,
  );
  const missing = new Set<string>();
  if (!source) missing.add('source');
  if (!analysis) missing.add('analysis');
  const issues = [feature?.issue, wall?.issue].filter((issue) => !!issue);
  for (const issue of issues)
    missing.add(`measurementStatus.${issue.field}.${issue.code}`);
  const { checks, selection } = analysis
    ? inspectAnalysis(analysis, source, policy, material, machine, missing, {
        featureAbsenceVerified: feature?.absenceVerified ?? false,
        featureNotRun: feature?.notRun ?? false,
        wallComplete: wall?.complete ?? true,
      })
    : { checks: [], selection: null };
  const complete =
    missing.size === 0 &&
    checks.length === 6 &&
    analysis?.repairStatus !== 'FAILED';
  // 가격은 형상(부피·크기·면적·방향)만 있으면 계산한다. 벽 두께·미세 형상·내부 빈 공간처럼 제작 검사 측정이
  // 빠진 품목은 판정 없이(verdict null) 운영자 확인(ANALYSIS_FAILED)으로 보내되 금액은 먼저 보인다
  const pricingReady =
    analysis !== null &&
    analysis.repairStatus !== 'FAILED' &&
    [...missing].every((name) => inspectionOnly(name, analysis));
  applyWallNotice(checks, wall?.excludedMm ?? null, policy, material.minWallMm);
  const verdict = aggregate(checks, complete);
  const limits = analysis
    ? resourceLimits(analysis, issues, feature?.notRunReason)
    : { incomplete: false, extra: false };
  // 상한으로 못 잰 미완료는 실패가 아니라 복잡한 모델이다. 끝까지 잰 판정에 상한이 섞였으면 판정은 두고 검토만 더한다
  const complexModel = (!complete && limits.incomplete) || limits.extra;
  const reviewReasons = dfmReviewReasons(
    complete,
    limits.incomplete,
    complexModel,
    verdict,
  );
  const judged: Judgement<(typeof issues)[number]> = {
    verdict,
    complete,
    canCalculate: complete,
    autoQuoteAllowed: complete && verdict !== 'FAIL' && !complexModel,
    checks,
    warnRuleCodes: checks
      .filter((c) => c.verdict === 'WARN')
      .map((c) => c.ruleCode),
    reviewReasons,
    incompleteMeasurements: [...missing],
    measurementIssues: issues,
  };
  return {
    itemNo,
    materialCode,
    pricingPolicyVersion: policy.version,
    machineProfileCode: machine.code,
    source: source
      ? { ...source, measuredTarget: analysis?.measuredTarget ?? null }
      : null,
    ...(options?.dfmCheckEnabled === false
      ? withoutDfmChecks(judged, pricingReady)
      : judged),
    /** DFM 검증 스위치. 금액 엔진도 이 값으로 장비 크기 판정을 검토 사유에 넣을지 정한다 */
    dfmCheckEnabled: options?.dfmCheckEnabled !== false,
    buildLimitMm: {
      x: machine.buildXMm,
      y: machine.buildYMm,
      z: machine.buildZMm,
    },
    selectedOrientation: selection
      ? {
          code: selection.code,
          measurementCode: selection.measurementCode,
          bboxMm: {
            x: selection.w.toNumber(),
            y: selection.d.toNumber(),
            z: selection.h.toNumber(),
          },
          overhangRatio: selection.overhangRatio,
        }
      : null,
    geometry: analysis ? pricingGeometry(analysis, pricingReady) : null,
  };
}
