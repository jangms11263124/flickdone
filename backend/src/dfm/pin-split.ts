import Decimal from 'decimal.js';
import { z } from 'zod';
import { PIN_LIMIT_REASONS } from './complex-model';

/** 핀 분리에서 벽 값에서 뺀 핀이 없는 상태. ABANDONED는 핀이 벽 값에 남아 MIN_WALL이 판정한다 (docs/ai/318) */
const NO_PIN_REMOVED = new Set([
  'NOT_NEEDED',
  'NO_PIN',
  'ABANDONED',
  'NOT_APPLIED',
]);
const pinSplitSchema = z.object({
  state: z.string().nullable(),
  p01State: z.string().nullable(),
  minimumPinWidthMm: z.number().positive().nullable(),
});
/** 포기 사유. 0.2.7 이전에 저장한 요약에는 없다 */
const pinReasonsSchema = z.object({
  state: z.string().nullable(),
  p01State: z.string().nullable(),
  reasonCode: z.string().nullable().optional(),
  p01Reason: z.string().nullable().optional(),
});

/**
 * 핀 분리를 시간 · 후보 수 상한으로 포기했으면 그 사유(국소 벽 쪽 먼저). 판정은 바꾸지 않고
 * 운영자 검토(COMPLEX_MODEL)를 더하는 데만 쓴다. 사유가 없는 옛 요약 · 다른 포기 사유는 null
 */
export function pinSplitLimit(value: unknown): string | null {
  const parsed = pinReasonsSchema.safeParse(value);
  if (!parsed.success) return null;
  const { state, p01State, reasonCode, p01Reason } = parsed.data;
  if (
    state === 'ABANDONED' &&
    reasonCode &&
    PIN_LIMIT_REASONS.includes(reasonCode)
  )
    return reasonCode;
  if (
    p01State === 'ABANDONED' &&
    p01Reason &&
    PIN_LIMIT_REASONS.includes(p01Reason)
  )
    return p01Reason;
  return null;
}

/** 미측정(NOT_RUN) MIN_FEATURE의 세부 종류 (결정 DFM-11). 없으면 지금처럼 일반 미측정 WARN */
export type PinSplitFinding =
  { kind: 'NO_PIN_REMOVED' } | { kind: 'PIN'; belowLimitMm: Decimal | null };

/**
 * 워커가 저장한 `mesh_analyses.pin_split`을 읽는다. 저장 전 분석·null·모르는 상태는 null(지금처럼 동의).
 * 굵기는 실제보다 클 수 있어 기준 미만일 때만 숫자를 쓴다 (docs/ai/318 5절)
 */
export function assessPinSplit(
  value: unknown,
  limit: Decimal,
): PinSplitFinding | null {
  const parsed = pinSplitSchema.safeParse(value);
  if (!parsed.success) return null;
  const { state, p01State, minimumPinWidthMm } = parsed.data;
  if (
    state !== null &&
    p01State !== null &&
    NO_PIN_REMOVED.has(state) &&
    NO_PIN_REMOVED.has(p01State)
  )
    return { kind: 'NO_PIN_REMOVED' };
  if (state !== 'APPLIED' && p01State !== 'APPLIED') return null;
  const width =
    minimumPinWidthMm === null ? null : new Decimal(minimumPinWidthMm);
  return { kind: 'PIN', belowLimitMm: width?.lt(limit) ? width : null };
}
