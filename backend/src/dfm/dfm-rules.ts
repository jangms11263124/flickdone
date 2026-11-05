import Decimal from 'decimal.js';
import type { dfmRuleCode, dfmVerdict } from '../db/schema';

export type DfmVerdict = (typeof dfmVerdict.enumValues)[number];
export type DfmCheck = {
  ruleCode: (typeof dfmRuleCode.enumValues)[number];
  verdict: DfmVerdict;
  measured: number | null;
  threshold: number | null;
  rawMeasured: string | null;
  unit: 'MM' | 'RATIO' | 'BOOLEAN' | null;
  explanation: string;
};

export function checkResult(
  ruleCode: DfmCheck['ruleCode'],
  verdict: DfmVerdict,
  explanation: string,
  measured: Decimal | null = null,
  threshold: Decimal | null = null,
  unit: DfmCheck['unit'] = null,
): DfmCheck {
  return {
    ruleCode,
    verdict,
    explanation,
    measured: measured?.toNumber() ?? null,
    threshold: threshold?.toNumber() ?? null,
    rawMeasured: measured?.toString() ?? null,
    unit,
  };
}

export function checkMinWall(value: Decimal, fail: Decimal, warn: Decimal) {
  if (value.lt(fail))
    return checkResult(
      'MIN_WALL',
      'FAIL',
      '벽이 너무 얇아 제작 중 깨질 수 있어요. 벽을 보강한 뒤 운영자에게 확인해 주세요.',
      value,
      fail,
      'MM',
    );
  return checkResult(
    'MIN_WALL',
    value.lt(warn) ? 'WARN' : 'PASS',
    value.lt(warn)
      ? '선택한 재질의 권장 벽 두께보다 얇아요. 벽 보강이나 다른 재질을 검토해 주세요.'
      : '선택한 재질의 벽 두께 기준을 충족해요.',
    value,
    warn,
    'MM',
  );
}
export function checkMinFeature(value: Decimal, limit: Decimal) {
  return checkResult(
    'MIN_FEATURE',
    value.lt(limit) ? 'WARN' : 'PASS',
    value.lt(limit)
      ? '작은 돌출부가 출력 중 손상될 수 있어요. 디테일을 굵게 만들어 주세요.'
      : '측정한 돌출부 두께가 기준을 충족해요.',
    value,
    limit,
    'MM',
  );
}
/** DFM-01. 호출 계층에서 검사 완료·부재 근거를 검증한 경우에만 사용한다. */
/** 정의서상 0.3mm 미만도 WARN뿐이라, 못 잰(`NOT_RUN`) 경우를 그보다 엄하게 검토로 막지 않는다 (S15P31D110-243) */
export function checkUnmeasuredFeature(limit: Decimal) {
  return checkResult(
    'MIN_FEATURE',
    'WARN',
    '돌출부 두께는 자동 검사 범위 밖이라 확인하지 못했어요. 가는 핀이나 리브가 있으면 출력 중 손상될 수 있어요.',
    null,
    limit,
    'MM',
  );
}
export function checkVerifiedFeatureAbsence(limit: Decimal) {
  return checkResult(
    'MIN_FEATURE',
    'PASS',
    '지원 범위의 검사를 완료해 돌출부가 없음을 확인했어요.',
    null,
    limit,
    'MM',
  );
}
export function checkOverhang(value: Decimal, limit: Decimal) {
  return checkResult(
    'OVERHANG',
    value.gt(limit) ? 'WARN' : 'PASS',
    value.gt(limit)
      ? '아래로 기울어진 면이 많아 서포트 자국과 후처리 비용이 늘 수 있어요.'
      : '오버행 면적 비율이 기준 이내예요.',
    value,
    limit,
    'RATIO',
  );
}
export function checkCavity(enclosed: boolean) {
  return checkResult(
    'ENCLOSED_CAVITY',
    enclosed ? 'WARN' : 'PASS',
    enclosed
      ? '내부에 레진이 갇힐 수 있어요. 배출구를 추가하는 방법을 검토해 주세요.'
      : '배출구 없는 내부 공간이 검출되지 않았어요.',
    new Decimal(enclosed ? 1 : 0),
    new Decimal(0),
    'BOOLEAN',
  );
}
