import type { ExplanationFact } from './dfm-explanation.types';

type Rule = ExplanationFact['ruleCode'];
/**
 * 원인 문장. 기본 문구와 같은 해요체이고 판정 코드(PASS·WARN·FAIL)는 고객 문장에 쓰지 않는다.
 * 판정이 확인한 범위(기준값과의 비교, 검사한 방향)만 말하고 물리적 결과나 모든 경우를 단정하지 않는다
 */
const reasons: Record<Rule, Record<ExplanationFact['verdict'], string>> = {
  MIN_WALL: {
    PASS: '선택한 재질의 벽 두께 기준을 충족해요.',
    WARN: '선택한 재질의 권장 벽 두께보다 얇아요.',
    FAIL: '제작 공정의 최소 벽 두께 기준보다 얇아요.',
  },
  MIN_FEATURE: {
    PASS: '돌출부 두께가 기준을 충족해요.',
    WARN: '작은 돌출부가 출력 중 부러지거나 뭉개질 수 있어요.',
    FAIL: '미세 피처 규칙에서 제작할 수 없다고 판정됐어요.',
  },
  OVERHANG: {
    PASS: '오버행 면적 비율이 기준 이내예요.',
    WARN: '아래로 기울어진 면이 많아 서포트 자국이 남고 후처리가 늘 수 있어요.',
    FAIL: '오버행 규칙에서 제작할 수 없다고 판정됐어요.',
  },
  ENCLOSED_CAVITY: {
    PASS: '배출구 없는 내부 공간이 검출되지 않았어요.',
    WARN: '배출구 없는 내부 공간에 레진이 갇힐 수 있어요.',
    FAIL: '밀폐 공동 규칙에서 제작할 수 없다고 판정됐어요.',
  },
  MESH_ERROR: {
    PASS: '원본 메시 검사를 통과했어요.',
    WARN: '원본 파일의 오류를 자동으로 고쳐서, 고친 형상을 확인해야 해요.',
    FAIL: '파일 오류를 자동으로 고치지 못했어요.',
  },
  BUILD_VOLUME: {
    PASS: '원본 방향으로 장비 크기 안에 들어가요.',
    WARN: '원본 방향으로는 장비의 출력 공간보다 커요.',
    // 판정은 축 정렬 6방향만 검사한다. 회전하면 들어갈 수 있으므로 검사 범위를 넘겨 말하지 않는다
    FAIL: '검사한 축 정렬 6방향 모두 장비의 출력 공간보다 커요.',
  },
};
/** 수치 문장. 값은 확정 결과의 문자열 그대로이며 반올림·단위 환산을 하지 않는다 */
const measures: Partial<
  Record<Rule, { subject: string; unit: string; limit: string }>
> = {
  MIN_WALL: { subject: '가장 얇은 벽은', unit: 'mm', limit: '이상이에요' },
  MIN_FEATURE: {
    subject: '가장 가는 돌출부는',
    unit: 'mm',
    limit: '이상이에요',
  },
  OVERHANG: { subject: '기울어진 면의 비율은', unit: '', limit: '이하예요' },
};
const advice = {
  THICKEN_WALL: '해당 벽을 두껍게 수정하는 방법을 검토해 주세요.',
  REVIEW_MATERIAL: '재질 변경이 가능한지는 운영자와 확인해 주세요.',
  THICKEN_FEATURE: '작은 돌출부를 굵게 수정하는 방법을 검토해 주세요.',
  REVIEW_SUPPORTS: '서포트와 표면 후처리 방법을 운영자와 확인해 주세요.',
  REVIEW_DRAIN: '배출구 추가 여부와 위치를 운영자와 검토해 주세요.',
  REVIEW_REPAIRED: '수리된 형상과 출력 파일을 확인해 주세요.',
  REVISE_FILE: '모델링 파일을 보완한 뒤 다시 검사해 주세요.',
  REVIEW_ROTATION: '권장 출력 방향과 형상 변경 여부를 확인해 주세요.',
  REVIEW_SPLIT: '분할 출력 등 가능한 방법을 운영자와 검토해 주세요.',
  ASK_OPERATOR: '제작 가능 여부와 필요한 조치를 운영자에게 확인해 주세요.',
} as const;
export type AdviceCode = keyof typeof advice;
const byRule: Record<Rule, AdviceCode[]> = {
  MIN_WALL: ['THICKEN_WALL', 'REVIEW_MATERIAL', 'ASK_OPERATOR'],
  MIN_FEATURE: ['THICKEN_FEATURE', 'ASK_OPERATOR'],
  OVERHANG: ['REVIEW_SUPPORTS', 'ASK_OPERATOR'],
  ENCLOSED_CAVITY: ['REVIEW_DRAIN', 'ASK_OPERATOR'],
  MESH_ERROR: ['REVIEW_REPAIRED', 'REVISE_FILE', 'ASK_OPERATOR'],
  BUILD_VOLUME: ['REVIEW_ROTATION', 'REVIEW_SPLIT', 'ASK_OPERATOR'],
};
export function allowedAdvice(fact: ExplanationFact): AdviceCode[] {
  if (fact.verdict === 'PASS') return [];
  if (fact.ruleCode === 'MIN_WALL' && fact.verdict === 'FAIL')
    return ['THICKEN_WALL', 'ASK_OPERATOR'];
  if (fact.ruleCode === 'MESH_ERROR')
    return fact.verdict === 'WARN'
      ? ['REVIEW_REPAIRED', 'ASK_OPERATOR']
      : ['REVISE_FILE', 'ASK_OPERATOR'];
  if (fact.ruleCode === 'BUILD_VOLUME')
    return fact.verdict === 'WARN'
      ? ['REVIEW_ROTATION', 'ASK_OPERATOR']
      : ['REVIEW_SPLIT', 'ASK_OPERATOR'];
  return [...byRule[fact.ruleCode]];
}
export function reasonCode(fact: ExplanationFact): string {
  return `${fact.ruleCode}_${fact.verdict}`;
}
/** 못 잰 미세 피처 WARN(NOT_RUN). 측정 뒤 WARN과 구분되게 미측정임을 남긴다 (S15P31D110-243) */
const unmeasuredFeature =
  '돌출부 두께는 자동 검사 범위 밖이라 확인하지 못했어요. 가는 핀이나 리브가 있으면 출력 중 부러지거나 뭉개질 수 있어요.';
/** 시험용: 모든 규칙·판정의 원인 문장 */
export function allReasonTexts(): string[] {
  return [
    ...Object.values(reasons).flatMap((byVerdict) => Object.values(byVerdict)),
    unmeasuredFeature,
  ];
}
export function reasonText(fact: ExplanationFact): string {
  if (
    fact.ruleCode === 'MIN_FEATURE' &&
    fact.verdict === 'WARN' &&
    fact.measured === null
  )
    return unmeasuredFeature;
  return reasons[fact.ruleCode][fact.verdict];
}
export function renderExplanation(
  fact: ExplanationFact,
  choices: AdviceCode[],
): string {
  const parts = [reasonText(fact)];
  const measure = measures[fact.ruleCode];
  // 밀폐 공동(0/1)은 원인 문장이 이미 있음/없음을 말하므로 수치를 붙이지 않는다
  if (measure && fact.measured !== null && fact.threshold !== null)
    parts.push(
      `${measure.subject} ${fact.measured}${measure.unit}이고, 기준은 ${fact.threshold}${measure.unit} ${measure.limit}.`,
    );
  parts.push(...choices.map((code) => advice[code]));
  return parts.join(' ');
}
