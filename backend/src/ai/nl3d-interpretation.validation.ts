import { z } from 'zod';
import {
  interpretationAnswerSchema,
  type InterpretationAnswer,
  type InterpretationInput,
} from './nl3d-interpretation.types';
import { CONTENT_REJECTION_MESSAGES, type SafetyCategory } from './nl3d-safety';
import { parseModelJson } from './nl3d-json';
import {
  EDIT_ROUTES,
  EDIT_SIDES,
  OPENING_FACES,
} from '../model-jobs/model-jobs.schema';

export const safetyCategorySchema = z.enum([
  'SEXUAL',
  'VIOLENCE_HATE',
  'WEAPON',
  'REAL_PERSON',
  'IP_CHARACTER',
]);
/** 안전 거절 응답. 이유는 분류별 고정 문구로 알리고 Qwen이 쓴 문장은 버린다 (S15P31D110-299) */
export function rejectedAnswer(category: SafetyCategory): InterpretationAnswer {
  const message = CONTENT_REJECTION_MESSAGES[category];
  return {
    kind: 'UNSUPPORTED',
    summaryKo: message,
    plan: null,
    questionsKo: [],
    warnings: [{ code: 'CONTENT_REJECTED', message }],
  };
}

/**
 * 반영하지 못한 조건의 안내 (S15P31D110-299). 같은 이유는 늘 같은 문장으로 알리도록 Qwen 문장을 바꾼다.
 * 만들 수 있는 계획(생성·편집)에 붙으면 "모양은 만들되 이것은 반영하지 못했다", 계획이 없으면 "이것은 여기서 정하지 않는다"
 */
const UNAPPLIED_MESSAGES = {
  COLOR_IS_MATERIAL: {
    plan: '색은 모델에 반영하지 못했어요. 출력물은 고른 레진 색으로 나오고, 원하는 색은 제작 조건의 도색(단색)으로 한 가지 색을 칠할 수 있어요.',
    none: '출력물은 레진 색(그레이 · 화이트 · 투명)으로 나와요. 다른 색은 제작 조건의 도색(단색)으로 한 가지 색만 칠할 수 있어요.',
  },
  ORDER_OPTION: {
    plan: '수량 · 재질 · 후가공 · 납기는 모델에 넣지 않았어요. 제작 조건에서 정해요.',
    none: '수량 · 재질 · 후가공 · 납기는 모델이 아니라 제작 조건에서 정해요.',
  },
} as const;
/** 생성·형태 편집의 크기 안내. 늘 이 문장으로 보인다 */
const APPROXIMATE_MESSAGE = '생성 모델의 세부 치수는 정확하지 않을 수 있어요.';
/**
 * 키링 구멍만 뚫는 편집의 요약. Qwen은 "윗면에 키링 구멍을 뚫어 주세요"처럼 부탁하는 말투나
 * 고객이 말한 면을 그대로 적었지만, 자리와 종류는 CPU 단계가 고른다 (S15P31D110-371, 11/13 실측)
 */
export const KEYRING_HOLE_SUMMARY =
  '키링을 달 수 있는 구멍을 뚫어요. 자리와 크기는 모양을 보고 정해요.';
/**
 * 범위 밖(OUT_OF_SCOPE) 이유는 Qwen 문장을 쓰되("사각뿔은 꼬리가 없어서 …"), 시스템 오류처럼 말하면 이 문장으로 바꾼다.
 * 11/11 실측: 머그컵에 "꼬리를 위로 올려 줘"를 보내면 매번 "오류가 발생했어요. 다시 요청해 주세요."라고 썼다.
 * 해석은 정상으로 끝났으므로 고객에게 오류라고 알리지 않는다
 */
export const OUT_OF_SCOPE_MESSAGE =
  '이 요청은 모델로 만들거나 고칠 수 없어요. 만들거나 고칠 모양을 적어 주세요.';
/** 원본을 고치는 중에 새로 만들기를 요청했을 때의 안내. 원본 종류마다 뺄 것을 말한다 */
export const NEW_MODEL_MESSAGES = {
  MODEL_JOB: '새로 만들려면 지금 모양을 뺀 뒤 다시 적어 주세요.',
  UPLOAD: '새로 만들려면 올린 파일을 뺀 뒤 다시 적어 주세요.',
} as const;
const SYSTEM_ERROR_WORDS = /오류|에러|장애|문제가\s*(발생|생겼)|실패했/;

function withOutOfScopeMessage(warnings: InterpretationAnswer['warnings']) {
  return warnings.map((warning) =>
    warning.code === 'OUT_OF_SCOPE' && SYSTEM_ERROR_WORDS.test(warning.message)
      ? { ...warning, message: OUT_OF_SCOPE_MESSAGE }
      : warning,
  );
}

function withUnappliedMessages(
  warnings: InterpretationAnswer['warnings'],
  hasPlan: boolean,
) {
  return warnings.map((warning) =>
    warning.code === 'COLOR_IS_MATERIAL' || warning.code === 'ORDER_OPTION'
      ? {
          ...warning,
          message: UNAPPLIED_MESSAGES[warning.code][hasPlan ? 'plan' : 'none'],
        }
      : warning,
  );
}

type InterpretationPlan = NonNullable<InterpretationAnswer['plan']>;

/** 생성 계획(generative)의 null 정리. 모드에 따라 쓰지 않는 필드는 뺀다 */
function omitGenerativeNulls(generative: Record<string, unknown>) {
  if (generative.subject === null) delete generative.subject;
  // 열린 면은 새로 만들 때만 쓴다(311). 생성인데 빠지면 닫힌 물체([])로 둔다: CPU가 속을 채우는 쪽이 안전하다
  if (generative.mode === 'GENERATE') generative.openings ??= [];
  else delete generative.openings;
  // 고치는 쪽은 형태 편집에만 쓴다(11/16). 없으면 GPU가 앞쪽 기본 방향으로 그린다
  if (generative.mode !== 'SHAPE_EDIT' || generative.editSide === null)
    delete generative.editSide;
  if (generative.mode !== 'SHAPE_EDIT' || generative.editRoute === null)
    delete generative.editRoute;
}

/** 작업 목록의 선택 필드 null 정리. 객체가 아닌 항목은 그대로 두고 스키마 검사에 맡긴다 */
function omitOperationNulls(operations: unknown[]) {
  for (const entry of operations) {
    if (!entry || typeof entry !== 'object') continue;
    const op = entry as Record<string, unknown>;
    for (const key of [
      'face',
      'keepProportions',
      'depthMm',
      'through',
      'offsetMm',
      'holeDiameterMm',
      'bandThicknessMm',
    ])
      if (op[key] === null) delete op[key];
  }
}

/** Qwen의 strict 스키마가 요구하는 nullable 선택 필드만 생략으로 바꾼다. */
function omitWireNulls(raw: unknown): unknown {
  const data = z.record(z.string(), z.unknown()).parse(raw);
  if (data.subjectKo === null) delete data.subjectKo;
  if (data.plan && typeof data.plan === 'object') {
    const plan = data.plan as Record<string, unknown>;
    if (plan.generative && typeof plan.generative === 'object')
      omitGenerativeNulls(plan.generative as Record<string, unknown>);
    if (Array.isArray(plan.operations)) omitOperationNulls(plan.operations);
  }
  return data;
}

/** 안전 거절. 거절 경고·분류·미지원·계획 없음이 모두 맞아야 고정 문구로 돌려준다 */
function rejectedResult(
  answer: InterpretationAnswer,
  rejected: boolean,
  safetyCategory: SafetyCategory | null,
) {
  if (
    !rejected ||
    !safetyCategory ||
    answer.kind !== 'UNSUPPORTED' ||
    answer.plan
  )
    throw new Error('MODEL_INVALID_OUTPUT');
  return { answer: rejectedAnswer(safetyCategory), category: safetyCategory };
}

/** 되물음·미지원 응답(계획 없음) 정리 */
function clarificationResult(answer: InterpretationAnswer) {
  if (
    answer.plan ||
    (answer.kind === 'NEEDS_CLARIFICATION' && !answer.questionsKo.length)
  )
    throw new Error('MODEL_INVALID_OUTPUT');
  if (
    answer.kind === 'UNSUPPORTED' &&
    !['COLOR_IS_MATERIAL', 'ORDER_OPTION', 'OUT_OF_SCOPE'].includes(
      answer.warnings[0]?.code ?? '',
    )
  )
    throw new Error('MODEL_INVALID_OUTPUT');
  // 미지원에 질문이 섞여 오면 버리지 않는다. 다시 물어도 같은 답이라 503이 됐다
  // (11/12 실측: 고양이 결과에 "좀 더 귀엽게 다시 만들어줘" 2/2).
  // 범위 밖이면 고객에게 묻고 싶은 것이라 되물음으로 바꾸고, 색·주문 조건이면 서버 고정 안내만 두고 질문을 버린다
  if (answer.kind === 'UNSUPPORTED' && answer.questionsKo.length) {
    if (answer.warnings[0]?.code === 'OUT_OF_SCOPE') {
      answer.kind = 'NEEDS_CLARIFICATION';
      answer.warnings = answer.warnings.filter(
        (warning) => warning.code !== 'OUT_OF_SCOPE',
      );
    } else answer.questionsKo = [];
  }
  delete answer.subjectKo;
  answer.warnings = withOutOfScopeMessage(
    withUnappliedMessages(answer.warnings, false),
  );
  // 미지원 요약은 안내 문장과 같게 둔다. Qwen 요약이 이유와 어긋나기도 했다(11/11: 이유는 "다시 적어 주세요", 요약은 "오류가 발생했어요")
  if (answer.kind === 'UNSUPPORTED')
    answer.summaryKo = answer.warnings[0]!.message;
  return { answer, category: null };
}

/** 계획과 원본 유무가 어긋날 때의 안내. 맞으면 null */
function sourceMismatchResult(
  kind: InterpretationAnswer['kind'],
  input: InterpretationInput,
): { answer: InterpretationAnswer; category: null } | null {
  if (kind === 'GENERATE' && input.source) {
    // 원본을 고치는 중에 새로 만들기를 요청했다. 되물으면 답에 같은 원본이 다시 붙어 같은 질문이 반복됐다
    // (11/12 실측 "다른 고양이로 다시 만들어줘"). 원본을 빼고 다시 적도록 안내만 하고, 화면이 빼기 버튼을 붙인다
    const message = NEW_MODEL_MESSAGES[input.sourceOrigin ?? 'UPLOAD'];
    return {
      answer: {
        kind: 'UNSUPPORTED' as const,
        summaryKo: message,
        plan: null,
        questionsKo: [],
        warnings: [{ code: 'NEW_MODEL_NEEDS_RESET' as const, message }],
      },
      category: null,
    };
  }
  if (kind !== 'GENERATE' && !input.source) {
    return {
      answer: {
        kind: 'NEEDS_CLARIFICATION' as const,
        summaryKo:
          '새로 만들기와 올린 파일 편집 중 원하는 작업을 확인해 주세요.',
        plan: null,
        questionsKo: ['편집할 STL 또는 OBJ 파일을 먼저 올려 주세요.'],
        warnings: [],
      },
      category: null,
    };
  }
  return null;
}

/** 새로 만들기의 크기 조정은 하나만, 5~200mm만 받고 가장 긴 변 기준 비율 유지로 고친다 */
function normalizeGenerateResize(plan: InterpretationPlan) {
  const resize = plan.operations.filter((op) => op.op === 'RESIZE');
  if (
    resize.length > 1 ||
    resize.some((op) => op.targetMm < 5 || op.targetMm > 200)
  )
    throw new Error('MODEL_INVALID_OUTPUT');
  plan.operations = plan.operations.map((op) =>
    op.op === 'RESIZE'
      ? { ...op, axis: 'LONGEST' as const, keepProportions: true }
      : op,
  );
}

/** 만들 수 있는 계획의 요약·안내 문구를 서버 고정 문장으로 맞춘다 */
function applyPlanNotices(
  answer: InterpretationAnswer,
  plan: InterpretationPlan,
) {
  if (
    answer.kind === 'PRECISE_EDIT' &&
    plan.operations.every((op) => op.op === 'KEYRING_HOLE')
  )
    answer.summaryKo = KEYRING_HOLE_SUMMARY;
  if (
    plan.generative &&
    !answer.warnings.some((w) => w.code === 'DIMENSIONS_APPROXIMATE')
  )
    answer.warnings.push({
      code: 'DIMENSIONS_APPROXIMATE',
      message: APPROXIMATE_MESSAGE,
    });
  answer.warnings = withOutOfScopeMessage(
    withUnappliedMessages(answer.warnings, true),
  ).map(
    // Qwen이 쓴 크기 안내는 "~있을 수 있습니다"처럼 합니다체가 섞여 고정 문구로 바꾼다 (QA B-10, S15P31D110-309)
    (warning) =>
      warning.code === 'DIMENSIONS_APPROXIMATE'
        ? { ...warning, message: APPROXIMATE_MESSAGE }
        : warning,
  );
}

export function validateInterpretation(
  raw: string,
  input: InterpretationInput,
) {
  const wire = interpretationAnswerSchema.extend({
    safetyCategory: safetyCategorySchema.nullable(),
  });
  const { safetyCategory, ...answer } = wire.parse(
    omitWireNulls(parseModelJson(raw)),
  );
  if (answer.warnings.some((w) => w.code === 'NEW_MODEL_NEEDS_RESET'))
    throw new Error('MODEL_INVALID_OUTPUT');
  const rejected = answer.warnings.some((w) => w.code === 'CONTENT_REJECTED');
  if (rejected || safetyCategory)
    return rejectedResult(answer, rejected, safetyCategory);
  if (answer.kind === 'NEEDS_CLARIFICATION' || answer.kind === 'UNSUPPORTED')
    return clarificationResult(answer);
  if (
    !answer.plan ||
    answer.questionsKo.length ||
    (answer.plan.generative?.mode ?? 'PRECISE_EDIT') !== answer.kind
  )
    throw new Error('MODEL_INVALID_OUTPUT');
  const mismatch = sourceMismatchResult(answer.kind, input);
  if (mismatch) return mismatch;
  if (answer.kind === 'GENERATE') normalizeGenerateResize(answer.plan);
  applyPlanNotices(answer, answer.plan);
  return { answer: interpretationAnswerSchema.parse(answer), category: null };
}

/** 242에서 실제 확인한 키 10개만 쓴다. 수치·문자열 한계는 planSchema로 다시 검사한다. */
export function interpretationJsonSchema() {
  type Schema = Record<string, unknown>;
  const str: Schema = { type: 'string' };
  const num: Schema = { type: 'number' };
  const bool: Schema = { type: 'boolean' };
  const nil: Schema = { type: 'null' };
  const nullable = (schema: Schema): Schema => ({ anyOf: [schema, nil] });
  const object = (properties: Record<string, Schema>): Schema => ({
    type: 'object',
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  });
  const face = nullable({
    enum: ['TOP', 'BOTTOM', 'FRONT', 'BACK', 'LEFT', 'RIGHT'],
    type: 'string',
  });
  const operations = {
    type: 'array',
    maxItems: 5,
    items: {
      anyOf: [
        object({
          op: { const: 'RESIZE' },
          axis: { type: 'string', enum: ['X', 'Y', 'Z', 'LONGEST'] },
          targetMm: num,
          keepProportions: nullable(bool),
        }),
        object({
          op: { const: 'HOLE' },
          face,
          diameterMm: num,
          depthMm: nullable(num),
          through: nullable(bool),
          offsetMm: nullable(object({ u: num, v: num })),
        }),
        // 키링은 CPU 단계가 자리와 종류(아이핀 · 관통)를 고른다 (S15P31D110-371). KEYRING_LOOP는 예전 작업용으로 계획에만 남는다
        object({ op: { const: 'KEYRING_HOLE' } }),
      ],
    },
  };
  return object({
    kind: {
      type: 'string',
      enum: [
        'GENERATE',
        'SHAPE_EDIT',
        'PRECISE_EDIT',
        'NEEDS_CLARIFICATION',
        'UNSUPPORTED',
      ],
    },
    subjectKo: nullable(str),
    summaryKo: str,
    plan: nullable(
      object({
        generative: nullable(
          object({
            mode: { type: 'string', enum: ['GENERATE', 'SHAPE_EDIT'] },
            promptEn: str,
            subject: nullable(str),
            openings: nullable({
              type: 'array',
              maxItems: OPENING_FACES.length,
              items: { type: 'string', enum: [...OPENING_FACES] },
            }),
            editSide: nullable({ type: 'string', enum: [...EDIT_SIDES] }),
            editRoute: nullable({ type: 'string', enum: [...EDIT_ROUTES] }),
          }),
        ),
        operations,
      }),
    ),
    questionsKo: { type: 'array', maxItems: 3, items: str },
    warnings: {
      type: 'array',
      maxItems: 20,
      items: object({
        code: {
          type: 'string',
          enum: [
            'DIMENSIONS_APPROXIMATE',
            'COLOR_IS_MATERIAL',
            'ORDER_OPTION',
            'OUT_OF_SCOPE',
            'CONTENT_REJECTED',
          ],
        },
        message: str,
      }),
    },
    safetyCategory: nullable({
      type: 'string',
      enum: safetyCategorySchema.options,
    }),
  });
}
