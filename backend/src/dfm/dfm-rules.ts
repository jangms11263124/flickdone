import Decimal from 'decimal.js';
import type { dfmRuleCode, dfmVerdict } from '../db/schema';
import type { PinSplitFinding } from './pin-split';

export type DfmVerdict = (typeof dfmVerdict.enumValues)[number];
export type DfmCheck = {
  ruleCode: (typeof dfmRuleCode.enumValues)[number];
  verdict: DfmVerdict;
  measured: number | null;
  threshold: number | null;
  rawMeasured: string | null;
  unit: 'MM' | 'RATIO' | 'BOOLEAN' | null;
  explanation: string;
  /** 미측정 MIN_FEATURE를 핀 분리 결과로 나눈 종류. 있으면 기본 문구를 AI 설명으로 바꾸지 않는다 (DFM-11) */
  pinSplit?: 'NO_PIN_REMOVED' | 'PIN_BELOW_LIMIT' | 'PIN_UNSIZED';
  /** 인정 벽 두께는 통과했지만 제외 관측(마주 보지 않는 면까지)이 짧아 붙인 MIN_WALL 안내. 기본 문구를 AI 설명으로 바꾸지 않는다 */
  wallNotice?: 'EXCLUDED_SHORT';
};
/** WARN이어도 주문 동의를 받지 않는 안내: 뺀 핀이 없는 미측정 미세 피처(DFM-11) · 벽 두께 제외 관측 */
export function waivesAck(check: Pick<DfmCheck, 'pinSplit' | 'wallNotice'>) {
  return (
    check.pinSplit === 'NO_PIN_REMOVED' || check.wallNotice === 'EXCLUDED_SHORT'
  );
}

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
/**
 * 인정 벽 두께는 기준을 넘지만, 마주 보지 않는 면까지의 짧은 거리(제외 관측)를 넣으면 판정이 나빠질 때의 안내.
 * 실측에서 이런 곳은 두꺼운 몸통 겉면의 주름 · 모서리 · 뾰족한 끝이라 검토로 막지 않고 동의 없는 WARN(고객 화면 '안내')으로 알린다.
 * 측정값 · 기준은 인정 벽 두께 판정 그대로 둔다
 */
export function checkMinWallNotice(value: Decimal, warn: Decimal): DfmCheck {
  return {
    ...checkResult(
      'MIN_WALL',
      'WARN',
      '벽 두께는 선택한 재질 기준을 충족해요. 다만 뾰족한 끝이나 접힌 모서리처럼 가는 곳은 출력할 때 조금 둥글게 나올 수 있어요.',
      value,
      warn,
      'MM',
    ),
    wallNotice: 'EXCLUDED_SHORT',
  };
}
export function checkMinFeature(value: Decimal, limit: Decimal) {
  return checkResult(
    'MIN_FEATURE',
    value.lt(limit) ? 'WARN' : 'PASS',
    value.lt(limit)
      ? '작은 돌출부가 출력 중 손상될 수 있어요. 작은 돌출부를 굵게 수정하는 방법을 검토해 주세요.'
      : '측정한 돌출부 두께가 기준을 충족해요.',
    value,
    limit,
    'MM',
  );
}
/** DFM-01. 호출 계층에서 검사 완료·부재 근거를 검증한 경우에만 사용한다. */
/** 정의서상 0.3mm 미만도 WARN뿐이라, 못 잰(`NOT_RUN`) 경우를 그보다 엄하게 검토로 막지 않는다 (S15P31D110-243) */
/** 핀 분리 결과가 있으면 문구와 동의 대상을 나눈다. 판정은 모두 WARN 그대로 (DFM-11) */
export function checkUnmeasuredFeature(
  limit: Decimal,
  pin: PinSplitFinding | null = null,
) {
  if (!pin)
    return checkResult(
      'MIN_FEATURE',
      'WARN',
      '돌출부 두께는 자동 검사 범위 밖이라 확인하지 못했어요. 가는 핀이나 얇은 보강대가 있으면 출력 중 손상될 수 있어요.',
      null,
      limit,
      'MM',
    );
  if (pin.kind === 'NO_PIN_REMOVED')
    return {
      ...checkResult(
        'MIN_FEATURE',
        'WARN',
        // ABANDONED는 핀을 찾았어도 벽 값에 남긴 것이라 '핀이 없다'고 말하지 않는다 (DFM-11)
        '돌출부 두께는 자동으로 재지 못했어요. 가는 부분은 벽 두께 검사에서 함께 확인했어요.',
        null,
        limit,
        'MM',
      ),
      pinSplit: 'NO_PIN_REMOVED' as const,
    };
  if (pin.belowLimitMm)
    return {
      ...checkResult(
        'MIN_FEATURE',
        'WARN',
        // 기록 굵기는 실제보다 클 수 있어 올림으로만 말한다 (docs/ai/318 5절)
        `약 ${pin.belowLimitMm.toDecimalPlaces(1, Decimal.ROUND_UP).toFixed(1)}mm 이하로 가는 부분이 있어요. 출력 중 부러지거나 뭉개질 수 있어요.`,
        null,
        limit,
        'MM',
      ),
      pinSplit: 'PIN_BELOW_LIMIT' as const,
    };
  return {
    ...checkResult(
      'MIN_FEATURE',
      'WARN',
      '가는 핀이 있어요. 굵기를 다 재지 못해 확인이 필요해요.',
      null,
      limit,
      'MM',
    ),
    pinSplit: 'PIN_UNSIZED' as const,
  };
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
      : '아래로 기울어진 면의 비율이 기준 이내예요.',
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
