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
  checkMinFeature,
  checkVerifiedFeatureAbsence,
  checkOverhang,
  checkCavity,
  type DfmCheck,
  type DfmVerdict,
} from './dfm-rules';
import { dfmMeasurementsSchema, dfmSourceSchema } from './dfm.schema';
import type { DfmEvaluationOptions } from './measurement-status.schema';
import { assessMinFeature } from './min-feature-measurement';

const inputSchema = z.object({
  itemNo: z.int().positive(),
  materialCode: z.string().min(1),
  source: dfmSourceSchema.nullable(),
  analysis: dfmMeasurementsSchema.nullable(),
});
export type DfmInput = z.input<typeof inputSchema>;
type Analysis = z.infer<typeof dfmMeasurementsSchema>;
type Selection = ReturnType<typeof chooseBuildOrientation>;

function meshCheck(a: Analysis, missing: Set<string>) {
  if (a.repairStatus === 'FAILED')
    return checkResult(
      'MESH_ERROR',
      'FAIL',
      '메시를 자동으로 수리하지 못했어요. 파일 보완과 운영자 확인이 필요해요.',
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
      '원본 메시의 오류를 자동 수리했어요. 수리된 형상과 출력 파일을 확인해 주세요.',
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
    '원본 메시의 밀폐성·매니폴드·자기교차 검사를 통과했어요.',
  );
}

function buildCheck(selection: Selection) {
  const descriptions = {
    PASS: '원본 방향으로 장비 크기 안에 들어가요.',
    WARN: '원본 방향은 장비 크기를 넘어요. 권장 방향으로 회전해 출력하는 방법을 확인해 주세요.',
    FAIL: '축 정렬 6방향 후보가 모두 장비 크기를 넘어요. 분할 출력 등 가능한 방법을 운영자가 검토해야 해요.',
  };
  return checkResult(
    'BUILD_VOLUME',
    selection.buildVolume,
    descriptions[selection.buildVolume],
  );
}

function scalarChecks(
  a: Analysis,
  policy: PolicySnapshot,
  materialWall: number,
  selection: Selection | null,
  missing: Set<string>,
  featureAbsenceVerified: boolean,
) {
  const checks: DfmCheck[] = [];
  const limits = policy.settings.DFM;
  if (a.wallThicknessP01Mm === null) missing.add('wallThicknessP01Mm');
  else
    checks.push(
      checkMinWall(
        a.wallThicknessP01Mm,
        new Decimal(limits.min_wall_fail_mm),
        new Decimal(materialWall),
      ),
    );
  if (featureAbsenceVerified)
    checks.push(
      checkVerifiedFeatureAbsence(new Decimal(limits.min_feature_warn_mm)),
    );
  else if (a.minFeatureMm === null) missing.add('minFeatureMm');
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

function pricingGeometry(a: Analysis, complete: boolean) {
  if (
    !complete ||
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
  featureAbsenceVerified: boolean,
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
      featureAbsenceVerified,
    ),
  );
  return { checks, selection };
}

function parseMeasurementInput(
  input: DfmInput,
  options?: DfmEvaluationOptions,
) {
  const feature = input.analysis
    ? assessMinFeature(
        input.analysis.minFeatureMm,
        input.analysis.measurementStatus,
        input.source,
        options?.verifiedFeatureProfiles ?? [],
      )
    : null;
  const normalized =
    input.analysis && feature
      ? {
          ...input,
          analysis: { ...input.analysis, minFeatureMm: feature.value },
        }
      : input;
  return { parsed: inputSchema.parse(normalized), feature };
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
  const { parsed, feature } = parseMeasurementInput(input, options);
  const { itemNo, materialCode, source, analysis } = parsed;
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
  const missing = new Set<string>();
  if (!source) missing.add('source');
  if (!analysis) missing.add('analysis');
  if (feature?.issue)
    missing.add(`measurementStatus.minFeatureMm.${feature.issue.code}`);
  const { checks, selection } = analysis
    ? inspectAnalysis(
        analysis,
        source,
        policy,
        material,
        machine,
        missing,
        feature?.absenceVerified ?? false,
      )
    : { checks: [], selection: null };
  const complete =
    missing.size === 0 &&
    checks.length === 6 &&
    analysis?.repairStatus !== 'FAILED';
  const verdict = aggregate(checks, complete);
  const reviewReasons: ('ANALYSIS_FAILED' | 'DFM_FAIL')[] = [];
  if (!complete) reviewReasons.push('ANALYSIS_FAILED');
  if (verdict === 'FAIL') reviewReasons.push('DFM_FAIL');
  return {
    itemNo,
    materialCode,
    pricingPolicyVersion: policy.version,
    machineProfileCode: machine.code,
    source: source
      ? { ...source, measuredTarget: analysis?.measuredTarget ?? null }
      : null,
    verdict,
    complete,
    canCalculate: complete,
    autoQuoteAllowed: complete && verdict !== 'FAIL',
    checks,
    warnRuleCodes: checks
      .filter((c) => c.verdict === 'WARN')
      .map((c) => c.ruleCode),
    reviewReasons,
    incompleteMeasurements: [...missing],
    measurementIssues: feature?.issue ? [feature.issue] : [],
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
    geometry: analysis ? pricingGeometry(analysis, complete) : null,
  };
}
