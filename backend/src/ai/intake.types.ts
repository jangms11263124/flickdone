import { findKeywords } from './intake-keywords';
import { z } from 'zod';
// r7(2026-11-13, S15P31D110-399, QA #31): 추천·성질 요청의 재질 질문에서 후보를 고르거나 나열하지 않는다
export const PROMPT_VERSION = 'intake-r7-be-diag-ctx-r1';
export type Fields = {
  materialCode?: string;
  quantity?: number;
  finishCodes?: string[];
  layerHeightMm?: number;
};
export type Options = {
  materialCode: string | null;
  quantity: number | null;
  finishCodes: string[];
  layerHeightMm: number | null;
};
export type IntakeInput = {
  text: string;
  today: string;
  items: {
    itemNo: number;
    fileName: string;
    fileRef: string; // 서버가 조회한 public ID. 모델이 발급하지 않는다.
    bboxMm?: {
      x: number;
      y: number;
      z: number;
    };
    current: Options;
  }[];
  history: {
    round: number;
    questions: string[];
    answer: string;
  }[];
  materials: {
    code: string;
    name: string;
    layerHeightsMm: number[];
    allowedFinishCodes: string[]; // 12.2에 추가: DB의 허용 관계
  }[];
  finishes: {
    code: string;
    name: string;
  }[];
  keywords: {
    caution: string[];
    prohibited: string[];
  };
  keywordTexts?: string[]; // 백엔드 메모·미지원 옵션 원문. 키워드 재검사용이며 모델 지시가 아니다.
  // 사양서 쪽별 전사(F1-04, 개인정보를 가린 글). 근거 확인 범위에 들어가고 근거에 쪽 번호를 붙인다
  specPages?: { page: number; text: string }[];
};
export type Choice = {
  label: string;
  fields: Partial<Options>;
};
export type Conflict = {
  itemNo?: number;
  field: string;
  message: string;
  options: string[]; // 팀 12.2 계약 유지
  choices: Choice[]; // 추가: 버튼 선택 후 고객 PATCH에 보낼 값
};
export type Evidence = Record<
  string,
  {
    quote: string;
    page?: number;
  }
>;
export type Proposal = {
  items: {
    itemNo: number;
    fields: Fields;
    evidence: Evidence;
  }[];
  common: {
    requestedDueDate?: string;
    evidence: Evidence;
  };
  missing: {
    itemNo: number;
    field: 'quantity' | 'materialCode';
  }[];
  conflicts: Conflict[];
  questions: string[];
  flaggedKeywords: string[];
  unboundCandidates: {
    candidateRef: string;
    fileRef: string | null;
    fields: Fields;
    evidence: Evidence;
  }[];
};
const nullableText = z.string().max(4000).nullable();
const field = z.enum([
  'material',
  'quantity',
  'finishes',
  'due',
  'item',
  'layer_height_mm',
]);
export const extractionSchema = z.strictObject({
  intent: z.enum(['ORDER_REQUEST', 'NON_ORDER']),
  items: z
    .array(
      z.strictObject({
        line_ref: z.string().min(1).max(100),
        file_ref: z.string().max(100).nullable(),
        material: z.string().max(32).nullable(),
        quantity: z.number().int().min(1).max(10000).nullable(),
        layer_height_mm: z.number().positive().nullable(),
        finishes: z.strictObject({
          mode: z.enum([
            'unspecified',
            'explicit_none',
            'specified',
            'needs_confirmation',
          ]),
          codes: z.array(z.string().max(32)).max(20),
        }),
        due: z.strictObject({
          mode: z.enum([
            'DATE',
            'FLEXIBLE',
            'UNSPECIFIED',
            'NEEDS_CONFIRMATION',
          ]),
          date: z.iso.date().nullable(),
        }),
        raw_fields: z.strictObject({
          material: nullableText,
          quantity: nullableText,
          finishes: nullableText,
          due: nullableText,
        }),
      }),
    )
    .max(99),
  issues: z
    .array(
      z.strictObject({
        field,
        type: z.enum([
          'missing',
          'invalid',
          'ambiguous',
          'conflict',
          'unsupported',
        ]),
        evidence: nullableText,
        line_ref: nullableText,
        file_ref: nullableText,
      }),
    )
    .max(200),
  clarification_questions: z
    .array(
      z.strictObject({
        fields: z.array(field).max(6),
        question: z.string().min(1).max(1000),
        line_refs: z.array(z.string()).max(99),
        file_refs: z.array(z.string()).max(99),
      }),
    )
    .max(100),
});
export type Extraction = z.infer<typeof extractionSchema>;
export type Attempt = {
  attemptNo: number;
  rawOutput: string;
  model: string;
  latencyMs: number;
  schemaValid: boolean;
  error: string | null;
};
export abstract class IntakeProvider {
  abstract complete(
    input: IntakeInput,
    errors: string[],
  ): Promise<{
    rawOutput: string;
    model: string;
    latencyMs: number;
  }>;
}
export function emptyProposal(input: IntakeInput): Proposal {
  return {
    items: [],
    common: { evidence: {} },
    conflicts: [],
    questions: [],
    missing: input.items.flatMap((item) => [
      ...(item.current.materialCode
        ? []
        : [{ itemNo: item.itemNo, field: 'materialCode' as const }]),
      ...(item.current.quantity
        ? []
        : [{ itemNo: item.itemNo, field: 'quantity' as const }]),
    ]),
    flaggedKeywords: findKeywords(input),
    unboundCandidates: [],
  };
}
export function validOptions(options: Options, input: IntakeInput): boolean {
  const material = input.materials.find(
    (row) => row.code === options.materialCode,
  );
  if (options.materialCode && !material) return false;
  if (
    options.quantity !== null &&
    (!Number.isInteger(options.quantity) ||
      options.quantity < 1 ||
      options.quantity > 10000)
  )
    return false;
  if (
    options.finishCodes.some(
      (code) => !input.finishes.some((f) => f.code === code),
    )
  )
    return false;
  if (
    material &&
    options.finishCodes.some(
      (code) => !material.allowedFinishCodes.includes(code),
    )
  )
    return false;
  if (
    options.layerHeightMm !== null &&
    !material?.layerHeightsMm.includes(options.layerHeightMm)
  )
    return false;
  return true;
}
