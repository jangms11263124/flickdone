import type { Policy } from './policy-types.js';

export const CONTRACT_VERSION = 'ai-intake-service-0.1.2';
export const PROMPT_VERSION = 'intake-service-v1.1-20261020-r5';
export const SPEC_PROMPT_VERSION = 'spec-ocr-v1-20261020';
export type Field =
  | 'material'
  | 'quantity'
  | 'finishes'
  | 'due'
  | 'item'
  | 'layer_height_mm';
export type Options = {
  materialCode: string | null;
  quantity: number | null;
  finishCodes: string[];
  layerHeightMm: number | null;
};
export type Item = Options & { itemNo: number; fileId: string };
export type FileRef = { fileId: string; fileName: string; unit: 'MM' | 'INCH' };
export type RawItem = {
  line_ref: string;
  file_ref: string | null;
  material: string | null;
  quantity: number | null;
  layer_height_mm: number | null;
  finishes: {
    mode: 'unspecified' | 'explicit_none' | 'specified' | 'needs_confirmation';
    codes: string[];
  };
  due: {
    mode: 'DATE' | 'FLEXIBLE' | 'UNSPECIFIED' | 'NEEDS_CONFIRMATION';
    date: string | null;
  };
  raw_fields: {
    material: string | null;
    quantity: string | null;
    finishes: string | null;
    due: string | null;
  };
};
export type Extraction = {
  intent: 'ORDER_REQUEST' | 'NON_ORDER';
  items: RawItem[];
  issues: {
    line_ref: string | null;
    file_ref: string | null;
    field: Field;
    type: string;
    evidence: string | null;
  }[];
  clarification_questions: {
    line_refs: string[];
    file_refs: string[];
    fields: Field[];
    question: string;
  }[];
};
export type Evidence = {
  itemNo: number | null;
  field: Field;
  source: 'TEXT' | 'SPEC_DOC';
  quote: string;
  page?: number;
  specFileId?: string;
};
export type Question = {
  questionId: string;
  itemNo: number | null;
  lineRef?: string | null;
  candidateId?: string;
  conflictId?: string;
  field: Field;
  message: string;
};
export type Issue = {
  itemNo: number | null;
  lineRef?: string | null;
  candidateId?: string;
  conflictId?: string;
  field: Field;
  code: string;
  message: string;
};
export type Suggestion = {
  itemNo: number | null;
  fileId: string | null;
  candidateId?: string;
  lineRef: string;
  fields: Partial<Options>;
  evidence: Evidence[];
};
export type ConflictOption = {
  optionId: string;
  label: string;
  fields: Partial<Options>;
};
export type Conflict = {
  conflictId: string;
  itemNo: number | null;
  lineRef: string;
  candidateId?: string;
  fields: Field[];
  code: 'OPTIONS_INCOMPATIBLE';
  message: string;
  proposedFields: Partial<Options>;
  options: ConflictOption[];
};
export type UnboundCandidate = Suggestion & {
  candidateId: string;
  fileId: null;
  questions: Question[];
  issues: Issue[];
  conflicts: Conflict[];
};
export type Interpretation = {
  interpretationId: string;
  baseDraftVersion: number;
  contractVersion: string;
  itemSuggestions: Suggestion[];
  commonSuggestion: { requestedDueDate?: string | null };
  questions: Question[];
  issues: Issue[];
  conflicts: Conflict[];
  manualInputRequired: boolean;
  specReviewed: boolean;
  model: string;
  promptVersion: string;
};
export type Draft = {
  quoteNo: string;
  draftVersion: number;
  status: 'DRAFT';
  requestText: string;
  referenceDateTime: string;
  timeZone: 'Asia/Seoul';
  policyVersion: string;
  requestedDueDate: string | null;
  files: FileRef[];
  items: Item[];
  nextItemNo: number;
  clarificationRounds: number;
  failedRounds: number;
  reviewReasons: string[];
  intakeStatus: 'NEEDS_INPUT' | 'READY_FOR_ESTIMATE' | 'MANUAL_INPUT_REQUIRED';
  questions: Question[];
  pending: Interpretation | null;
  issues: Issue[];
  conflicts: Conflict[];
  unboundCandidates: UnboundCandidate[];
  messages: { role: 'customer' | 'assistant'; text: string; at: string }[];
  specFileId: string | null;
  specPages: SpecPage[];
};
export type SpecPage = {
  page: number;
  text: string;
  dimensionsMm: { x: number; y: number; z: number } | null;
  dimensionsQuote: string | null;
};
export type SpecImage = { page: number; dataUrl: string };
export type ModelResult = {
  rawOutput: string;
  rawModelOutput?: string;
  model: string;
  latencyMs: number;
};
export type ModelContext = { draft: Draft; text: string; policy: Policy };
export interface ModelProvider {
  readonly enabled: boolean;
  extract(
    context: ModelContext,
    retry: number,
    validationErrors?: string[],
  ): Promise<ModelResult>;
  readSpec(
    images: SpecImage[],
    validationErrors?: string[],
  ): Promise<ModelResult>;
}
export class AppError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
export const emptyOptions = (): Options => ({
  materialCode: null,
  quantity: null,
  finishCodes: [],
  layerHeightMm: null,
});
