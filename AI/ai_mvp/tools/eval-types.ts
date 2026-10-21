import type { Extraction, Field, RawItem } from '../src/contracts.js';

export type CaseInput = {
  user_text: string;
  reference_date: string;
  reference_datetime: string;
  files: { file_ref: string; file_name: string; unit: string }[];
};
export type InputRow = { case_id: string; input: CaseInput };
export type MetaRow = { case_id: string; split: string };
export type GoldLine = Omit<RawItem, 'line_ref' | 'raw_fields'> & {
  label: string;
};
export type Gold = {
  intent: Extraction['intent'];
  order_info: string;
  lines: GoldLine[];
  issues: {
    label: string | null;
    file_ref: string | null;
    field: Field;
    types: string[];
  }[];
  questions: { targets: [string, Field][]; must_mention_any?: string[] }[];
  allowed_question_fields?: Record<string, Field[]>;
};
export type GoldRow = { case_id: string; gold: Gold };
export type ResponseRow = {
  case_id: string;
  split?: string;
  raw_output: string | null;
  schema_valid: boolean;
  error: string | null;
  model?: string | null;
  latency_ms?: number | null;
  total_latency_ms?: number | null;
  attempts?: number;
  attempt?: number;
  real_model_call?: boolean;
};
export type NormalItem = {
  line_ref: string;
  file_ref: string | null;
  material: string | null;
  quantity: number | null;
  finishes_mode: RawItem['finishes']['mode'];
  requested_finishes: string[];
  applied_finishes: string[];
  requested_layer_height_mm: number | null;
  effective_layer_height_mm: number | null;
  layer_height_source: string;
  due_mode: RawItem['due']['mode'];
  due_date: string | null;
  raw_fields: RawItem['raw_fields'];
};
export type Normalized = {
  intent: string;
  order_info: string;
  dfm_status: string;
  validation_errors: string[];
  server_issues: { field: string; reason: string; line_ref?: string }[];
  items: NormalItem[];
  issues: Extraction['issues'];
  questions: Extraction['clarification_questions'];
};
export type CoreScore = {
  label: string;
  field: Field;
  correct: boolean;
  gold_null: boolean;
  pred?: unknown;
  gold?: unknown;
};
export type ValueScore = {
  label: string;
  correct: boolean;
  pred?: unknown;
  gold?: unknown;
};
export type QuestionScore = {
  index: number;
  targets: [string, Field][];
  status: string;
  review?: null;
  automatic_reasons?: string[];
};
export type Score = {
  case_id?: string;
  rubric: string;
  key: string;
  fail_reasons: string[];
  critical: string[];
  core_fields: CoreScore[];
  precision: ValueScore[];
  server_applied: ValueScore[];
  questions: QuestionScore[];
  reask: {
    question_index: number;
    label: string | null;
    field: Field;
    reason: string;
  }[];
  guessed: { label: string; field: string }[];
  pending: number[];
  result: string;
  order_info: { pred: string; gold: string; correct: boolean };
};
