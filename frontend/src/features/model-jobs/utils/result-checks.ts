import { describeMeasurements } from '@/features/files/utils/measurements';
import type { LengthUnit } from '@/features/files/utils/model-file';
import { dfmRuleName } from '@/features/quotes/utils/quote-sheet';
import type { ModelJobResult } from '../api/model-jobs-api';

/** ok: 출력할 수 있음 · 자동으로 고침, warn: 조심할 점(노란 세모), info: 견적에서 다시 확인 */
export type CheckTone = 'ok' | 'warn' | 'info';
export type ResultCheck = {
  key: string;
  tone: CheckTone;
  text: string;
  /** 한 줄 아래 작은 글 (확인하지 못한 규칙 이름) */
  detail?: string;
};

/** AI 서버가 고친 것. 체크 표시로 보인다 (계약 7.1 경고 코드) */
const FIXED_CODES = new Set([
  'THICKENED',
  'SCALED_TO_FIT',
  'LOOSE_PARTS_REMOVED',
  'HOLLOW_FILLED',
]);
/** 출력물에 남는 조심할 점 */
const CAUTION_CODES = new Set(['MULTIPLE_PARTS', 'OPENING_NOT_FORMED']);
/** 확인 카드에서 이미 알린 안내라 결과에서는 되풀이하지 않는다 */
const HIDDEN_CODES = new Set(['DIMENSIONS_APPROXIMATE']);

const DECIMAL = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 2 });

/**
 * MIN_WALL 안내(wallNotice EXCLUDED_SHORT): 벽 두께는 기준을 넘고, 뾰족한 끝 · 접힌 모서리의 짧은 관측만 측정에서 뺐다.
 * 견적(dfm-rules.ts checkMinWallNotice)처럼 '얇은 부분'으로 말하지 않고 동의 없는 안내로 둔다
 */
const WALL_NOTICE_TEXT =
  '벽 두께는 기준을 충족해요 · 뾰족한 끝이나 접힌 모서리는 조금 둥글게 나올 수 있어요';
/** 벽 두께를 재지 못하면 출력할 수 있다고 미리 말하지 않는다 (견적이 자동 견적을 보류한다) */
const WALL_UNMEASURED_TEXT = '출력할 수 있는지는 견적 단계에서 확인해요';

type DfmCheck = ModelJobResult['dfmPreview']['checks'][number];

const isWallNotice = (check: DfmCheck) =>
  check.ruleCode === 'MIN_WALL' &&
  check.verdict === 'WARN' &&
  check.wallNotice === 'EXCLUDED_SHORT';

function wallUnmeasured(result: ModelJobResult) {
  const { dfmPreview } = result;
  return (
    dfmPreview.unmeasured.includes('MIN_WALL') ||
    dfmPreview.checks.some(
      (c) => c.ruleCode === 'MIN_WALL' && c.verdict === 'UNMEASURED',
    )
  );
}

const numberOf = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/** 받침 필요 면 비율 (OVERHANG measured 0~1) → 36%. 값이 없으면 null */
export function overhangPercent(result: ModelJobResult): number | null {
  const check = result.dfmPreview.checks.find((c) => c.ruleCode === 'OVERHANG');
  const ratio = numberOf(check?.measured);
  return ratio === null ? null : Math.round(ratio * 100);
}

/** 미리 판정에서 WARN인 규칙의 고객 문구 (와이어프레임 GenResult "받침이 필요한 면이 36%예요 · …") */
function warnText(check: DfmCheck, result: ModelJobResult): string {
  const measured = numberOf(check.measured);
  switch (check.ruleCode) {
    case 'OVERHANG': {
      const percent = overhangPercent(result);
      return percent === null
        ? '받침이 필요한 면이 많아요 · 후처리 비용이 조금 올라가요'
        : `받침이 필요한 면이 ${percent}%예요 · 후처리 비용이 조금 올라가요`;
    }
    case 'MIN_WALL':
      return measured === null
        ? '얇은 부분이 있어요'
        : `얇은 부분이 있어요 · 가장 얇은 곳 ${DECIMAL.format(measured)}mm`;
    case 'MIN_FEATURE':
      return measured === null
        ? '아주 가는 부분이 있어요'
        : `아주 가는 부분이 있어요 · 가장 가는 곳 ${DECIMAL.format(measured)}mm`;
    default:
      return `${dfmRuleName(check.ruleCode)} · 견적 단계에서 다시 확인해요`;
  }
}

/**
 * 결과 카드의 확인 줄 (계약 7.1 dfmPreview · warnings). 순서: 출력 가능 판정 → 자동으로 고친 것 →
 * 조심할 점(WARN 규칙 · 떨어진 부분) → 확인하지 못한 항목. 서버 경고 문구(message)는 고객 문구라 그대로 쓴다.
 * 전체 판정 FAIL은 결과를 만들지 않아 오지 않지만, 오면 출력 가능이라고 말하지 않는다
 */
export function resultChecks(result: ModelJobResult): ResultCheck[] {
  const { dfmPreview } = result;
  const checks: ResultCheck[] = [verdictCheck(result)];
  const warnings = result.warnings.filter((w) => !HIDDEN_CODES.has(w.code));
  for (const w of warnings) {
    if (FIXED_CODES.has(w.code)) {
      checks.push({ key: `fixed-${w.code}`, tone: 'ok', text: w.message });
    }
  }
  for (const check of dfmPreview.checks) {
    if (isWallNotice(check)) {
      checks.push({
        key: `rule-${check.ruleCode}`,
        tone: 'info',
        text: WALL_NOTICE_TEXT,
      });
    } else if (check.verdict === 'WARN') {
      checks.push({
        key: `rule-${check.ruleCode}`,
        tone: 'warn',
        text: warnText(check, result),
      });
    }
  }
  for (const w of warnings) {
    if (FIXED_CODES.has(w.code)) continue;
    checks.push({
      key: `note-${w.code}`,
      tone: CAUTION_CODES.has(w.code) ? 'warn' : 'info',
      text: w.message,
    });
  }
  // 규칙별 UNMEASURED도 전체 목록(unmeasured)에 모인다(계약 7.1). 둘 중 어느 쪽만 와도 보인다
  const unmeasured = [
    ...new Set([
      ...dfmPreview.unmeasured,
      ...dfmPreview.checks
        .filter((c) => c.verdict === 'UNMEASURED')
        .map((c) => c.ruleCode),
    ]),
  ];
  if (unmeasured.length > 0) {
    checks.push({
      key: 'unmeasured',
      tone: 'info',
      text: '일부 항목은 견적 단계에서 다시 확인해요',
      detail: `확인하지 못함 · ${unmeasured.map(dfmRuleName).join(' · ')}`,
    });
  }
  return checks;
}

/** 확인 줄 맨 위의 판정 한 줄 */
function verdictCheck(result: ModelJobResult): ResultCheck {
  if (result.dfmPreview.verdict === 'FAIL') {
    return {
      key: 'verdict',
      tone: 'warn',
      text: '출력하기 어려운 부분이 있어요 · 견적 단계에서 다시 확인해요',
    };
  }
  if (wallUnmeasured(result)) {
    return { key: 'verdict', tone: 'info', text: WALL_UNMEASURED_TEXT };
  }
  return { key: 'verdict', tone: 'ok', text: '출력할 수 있는 모양이에요' };
}

/** 알림 · 요약에 쓰는 판정 한 줄 (와이어프레임 "2분 08초 · 출력할 수 있는 모양이에요") */
export function verdictLine(result: ModelJobResult): string {
  if (result.dfmPreview.verdict === 'FAIL')
    return '견적 단계에서 다시 확인해요';
  if (wallUnmeasured(result)) return WALL_UNMEASURED_TEXT;
  return '출력할 수 있는 모양이에요';
}

/** 치수는 소수 한 자리 ("26.1", "5.0") */
export const oneDecimal = (value: number) => value.toFixed(1);

/**
 * 모델 칸 아래 치수 (와이어프레임 GenResult "크기 (mm) 26.1 × 22.4 × 40.0 · 부피 9.1 cm³ · 받침 필요 면 36%").
 * AI 서버 측정값이다. 표면적은 결과에 없어 뺀다(등록한 뒤 02 분석값으로 보인다).
 * unit이 INCH면 올린 파일 치수처럼 inch · in³로 보인다(3차 QA 5번, 같은 환산 describeMeasurements)
 */
export function resultMeasurements(
  result: ModelJobResult,
  unit: LengthUnit = 'MM',
) {
  const { bboxMm, volumeMm3 } = result.mesh;
  const overhang = overhangPercent(result);
  const shown = describeMeasurements({ bboxMm, volumeMm3 }, unit);
  return [
    {
      term: unit === 'INCH' ? '크기 (inch)' : '크기 (mm)',
      value: shown.size ?? '',
    },
    { term: '부피', value: shown.volume ?? '' },
    ...(overhang === null
      ? []
      : [{ term: '받침 필요 면', value: `${overhang}%` }]),
  ];
}
