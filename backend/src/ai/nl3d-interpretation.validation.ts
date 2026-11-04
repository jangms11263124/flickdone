import { z } from 'zod';
import {
  interpretationAnswerSchema,
  type InterpretationAnswer,
  type InterpretationInput,
} from './nl3d-interpretation.types';
import { CONTENT_REJECTION_MESSAGE } from './nl3d-safety';
import { parseModelJson } from './nl3d-json';

export const safetyCategorySchema = z.enum([
  'SEXUAL',
  'VIOLENCE_HATE',
  'WEAPON',
  'REAL_PERSON',
  'IP_CHARACTER',
]);
export function rejectedAnswer(): InterpretationAnswer {
  return {
    kind: 'UNSUPPORTED',
    summaryKo: CONTENT_REJECTION_MESSAGE,
    plan: null,
    questionsKo: [],
    warnings: [
      { code: 'CONTENT_REJECTED', message: CONTENT_REJECTION_MESSAGE },
    ],
  };
}

/** Qwen의 strict 스키마가 요구하는 nullable 선택 필드만 생략으로 바꾼다. */
function omitWireNulls(raw: unknown): unknown {
  const data = z.record(z.string(), z.unknown()).parse(raw);
  if (data.subjectKo === null) delete data.subjectKo;
  if (data.plan && typeof data.plan === 'object') {
    const plan = data.plan as Record<string, unknown>;
    if (plan.generative && typeof plan.generative === 'object') {
      const generative = plan.generative as Record<string, unknown>;
      if (generative.subject === null) delete generative.subject;
    }
    if (Array.isArray(plan.operations))
      for (const entry of plan.operations) {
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
  return data;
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
  const rejected = answer.warnings.some((w) => w.code === 'CONTENT_REJECTED');
  if (rejected || safetyCategory) {
    if (
      !rejected ||
      !safetyCategory ||
      answer.kind !== 'UNSUPPORTED' ||
      answer.plan
    )
      throw new Error('MODEL_INVALID_OUTPUT');
    return { answer: rejectedAnswer(), category: safetyCategory };
  }
  if (answer.kind === 'NEEDS_CLARIFICATION' || answer.kind === 'UNSUPPORTED') {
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
    if (answer.kind === 'UNSUPPORTED' && answer.questionsKo.length)
      throw new Error('MODEL_INVALID_OUTPUT');
    delete answer.subjectKo;
    return { answer, category: null };
  }
  if (
    !answer.plan ||
    answer.questionsKo.length ||
    (answer.plan.generative?.mode ?? 'PRECISE_EDIT') !== answer.kind
  )
    throw new Error('MODEL_INVALID_OUTPUT');
  if ((answer.kind === 'GENERATE') !== (input.source === null)) {
    return {
      answer: {
        kind: 'NEEDS_CLARIFICATION' as const,
        summaryKo:
          '새로 만들기와 올린 파일 편집 중 원하는 작업을 확인해 주세요.',
        plan: null,
        questionsKo: [
          input.source
            ? '올린 파일을 편집할까요, 새 모델을 만들까요?'
            : '편집할 STL 또는 OBJ 파일을 먼저 올려 주세요.',
        ],
        warnings: [],
      },
      category: null,
    };
  }
  if (answer.kind === 'GENERATE') {
    const resize = answer.plan.operations.filter((op) => op.op === 'RESIZE');
    if (
      resize.length > 1 ||
      resize.some((op) => op.targetMm < 5 || op.targetMm > 200)
    )
      throw new Error('MODEL_INVALID_OUTPUT');
    answer.plan.operations = answer.plan.operations.map((op) =>
      op.op === 'RESIZE'
        ? { ...op, axis: 'LONGEST' as const, keepProportions: true }
        : op,
    );
  }
  if (
    answer.plan.generative &&
    !answer.warnings.some((w) => w.code === 'DIMENSIONS_APPROXIMATE')
  )
    answer.warnings.push({
      code: 'DIMENSIONS_APPROXIMATE',
      message: '생성 모델의 세부 치수는 정확하지 않을 수 있어요.',
    });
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
        object({
          op: { const: 'KEYRING_LOOP' },
          face,
          holeDiameterMm: nullable(num),
          bandThicknessMm: nullable(num),
        }),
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
