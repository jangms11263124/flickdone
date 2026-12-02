import type {
  ModelJobCreate,
  ModelJobFailure,
  ModelJobOperation,
} from '../api/model-jobs-api';
import { AXIS_NAME } from './precise-ops';
import {
  BAND_RANGE,
  DEFAULT_BAND_MM,
  DEFAULT_HOLE_MM,
  HOLE_RANGE,
  rangeError,
  type Range,
} from './plan-draft';

/**
 * 정밀 편집 수치 고치기 (S15P31D110-235). 크기 · 구멍 · 고리 치수로 실패한 정밀 편집을 연산은 그대로 두고 수치만 바꿔
 * 다시 접수한다. 위치(면 · offsetMm) · 끝까지 뚫기는 바꾸지 않는다(입력창에 새로 적는다)
 */

export type PreciseField =
  'targetMm' | 'diameterMm' | 'depthMm' | 'holeDiameterMm' | 'bandThicknessMm';

/** 수치 범위 (계약 5.4). 구멍 깊이의 위 한계는 그 축 길이라 화면은 장비 높이까지만 본다 */
export const PRECISE_RANGE: Record<PreciseField, Range> = {
  targetMm: { min: 1, max: 210 },
  diameterMm: { min: 0.8, max: 50 },
  depthMm: { min: 0.5, max: 210 },
  holeDiameterMm: HOLE_RANGE,
  bandThicknessMm: BAND_RANGE,
};

export type PreciseInput = {
  key: PreciseField;
  /** 칸 앞 짧은 이름 ("지름") */
  prefix: string;
  /** 화면 읽기 프로그램용 이름 ("구멍 지름") */
  label: string;
};

/** 연산마다 고칠 수 있는 칸. 키링 구멍은 자리 · 크기를 서버가 정해 칸이 없다 */
export function preciseInputs(op: ModelJobOperation): PreciseInput[] {
  switch (op.op) {
    case 'RESIZE': {
      const axis = AXIS_NAME[op.axis];
      return [{ key: 'targetMm', prefix: axis, label: axis }];
    }
    case 'HOLE':
      return [
        { key: 'diameterMm', prefix: '지름', label: '구멍 지름' },
        ...(op.through
          ? []
          : [{ key: 'depthMm' as const, prefix: '깊이', label: '구멍 깊이' }]),
      ];
    case 'KEYRING_LOOP':
      return [
        { key: 'holeDiameterMm', prefix: '구멍', label: '고리 구멍 지름' },
        { key: 'bandThicknessMm', prefix: '두께', label: '고리 두께' },
      ];
    case 'KEYRING_HOLE':
      return [];
  }
}

function currentValue(
  op: ModelJobOperation,
  key: PreciseField,
): number | undefined {
  switch (op.op) {
    case 'RESIZE':
      return key === 'targetMm' ? op.targetMm : undefined;
    case 'HOLE':
      if (key === 'diameterMm') return op.diameterMm;
      return key === 'depthMm' ? op.depthMm : undefined;
    case 'KEYRING_LOOP':
      if (key === 'holeDiameterMm') return op.holeDiameterMm ?? DEFAULT_HOLE_MM;
      return key === 'bandThicknessMm'
        ? (op.bandThicknessMm ?? DEFAULT_BAND_MM)
        : undefined;
    case 'KEYRING_HOLE':
      return undefined;
  }
}

/** 입력 중인 글자(빈칸 · 소수점)를 그대로 둔다. 연산 순서와 같은 순서다 */
export type PreciseDraft = Partial<Record<PreciseField, string>>[];

/** 칸 이름: 연산 순서 + 칸 ("1.diameterMm"). 실패 details.fields의 경로와 견준다 */
export const fieldKey = (index: number, key: PreciseField) => `${index}.${key}`;

export function preciseDraft(ops: readonly ModelJobOperation[]): PreciseDraft {
  return ops.map((op) =>
    Object.fromEntries(
      preciseInputs(op).map(({ key }) => [
        key,
        String(currentValue(op, key) ?? ''),
      ]),
    ),
  );
}

/** 범위를 벗어난 칸의 오류 문구 ("0.8~50mm로 적어주세요") */
export function preciseErrors(
  draft: PreciseDraft,
  ops: readonly ModelJobOperation[],
): Record<string, string> {
  const errors: Record<string, string> = {};
  ops.forEach((op, index) => {
    for (const { key } of preciseInputs(op)) {
      const message = rangeError(draft[index]?.[key] ?? '', PRECISE_RANGE[key]);
      if (message) errors[fieldKey(index, key)] = message;
    }
  });
  return errors;
}

/** 고친 수치를 연산에 넣는다. 연산 순서 · 면 · 위치는 그대로다. preciseErrors가 비어 있을 때만 부른다 */
export function applyPreciseDraft(
  ops: readonly ModelJobOperation[],
  draft: PreciseDraft,
): ModelJobOperation[] {
  return ops.map((op, index) => {
    const values = draft[index] ?? {};
    const value = (key: PreciseField, fallback: number | undefined) =>
      values[key] === undefined ? fallback : Number(values[key]);
    switch (op.op) {
      case 'RESIZE':
        return {
          ...op,
          targetMm: value('targetMm', op.targetMm) ?? op.targetMm,
        };
      case 'HOLE': {
        const next = {
          ...op,
          diameterMm: value('diameterMm', op.diameterMm) ?? op.diameterMm,
        };
        const depth = op.through ? undefined : value('depthMm', op.depthMm);
        return depth === undefined ? next : { ...next, depthMm: depth };
      }
      case 'KEYRING_LOOP':
        return {
          ...op,
          holeDiameterMm: value('holeDiameterMm', op.holeDiameterMm),
          bandThicknessMm: value('bandThicknessMm', op.bandThicknessMm),
        };
      case 'KEYRING_HOLE':
        return op;
    }
  });
}

/** 정밀 편집 접수 본문. 고치는 원본(올린 파일 · 고른 모양)은 흐름(useTextToModel.confirm)이 붙인다 */
export function preciseBody(
  ops: readonly ModelJobOperation[],
  draft: PreciseDraft,
  interpretationId?: string,
): ModelJobCreate {
  return {
    plan: { generative: null, operations: applyPreciseDraft(ops, draft) },
    ...(interpretationId ? { interpretationId } : {}),
  };
}

const FIELD_PATH = /^plan\.operations\.(\d+)(?:\.(\w+))?$/;

/** 키링 구멍을 낼 자리를 찾지 못한 실패 (OPERATION_FAILED, S15P31D110-371) */
export const KEYRING_HOLE_FAILED = '키링 구멍을 낼 자리를 찾지 못했어요';

/**
 * 실패가 가리킨 곳 (계약 7.2 details): PLAN_INVALID의 fields(경로 · 이유)와 OPERATION_FAILED의 operationIndex.
 * 그 연산에 고칠 칸이 있으면 칸(fields), 칸이 없으면 그 연산 줄(operations), 없는 연산 · 계획 밖이면 카드 아래(general)에 둔다.
 * 이유를 하나도 버리지 않는다
 */
export function failedPlaces(
  failure: ModelJobFailure | null | undefined,
  ops: readonly ModelJobOperation[],
): {
  fields: Record<string, string>;
  operations: Record<number, string>;
  general: string[];
} {
  const fields: Record<string, string> = {};
  const operations: Record<number, string> = {};
  const general: string[] = [];
  for (const field of failure?.details.fields ?? []) {
    const match = FIELD_PATH.exec(field.path);
    const index = match ? Number(match[1]) : -1;
    const op = ops[index];
    const input = op && preciseInputs(op).find((i) => i.key === match?.[2]);
    if (input) fields[fieldKey(index, input.key)] = field.reason;
    else if (op) operations[index] = field.reason;
    else general.push(field.reason);
  }
  const index = failure?.details.operationIndex;
  if (index !== undefined && operations[index] === undefined) {
    const op = ops[index];
    // 키링 구멍은 고객이 정한 값이 없어 자리를 찾지 못한 것이다 (S15P31D110-371)
    if (op?.op === 'KEYRING_HOLE') operations[index] = KEYRING_HOLE_FAILED;
    else if (op) operations[index] = '이 값으로 넣지 못했어요';
    else general.push('이 값으로 넣지 못했어요');
  }
  return { fields, operations, general: [...new Set(general)] };
}
