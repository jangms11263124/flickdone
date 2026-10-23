/** Evaluation-only port of intake_db.normalize; this does not access a database. */
import { Ajv2020 } from 'ajv/dist/2020.js';
import { rawSchema, policy } from '../src/assets.js';
import { validDate } from '../src/validation.js';
import type { Extraction } from '../src/contracts.js';
import type { CaseInput, Gold, Normalized } from './eval-types.js';
import { compareText } from './ordering.js';
// Historical int64 quantities exceed JavaScript's exact integer range.
// Fail closed outside that range instead of scoring a rounded quantity.
const historicalSchema = structuredClone(rawSchema);
historicalSchema.properties.items.items.properties.quantity.maximum =
  Number.MAX_SAFE_INTEGER;
const validate = new Ajv2020({ strict: false, allowUnionTypes: true }).compile(
  historicalSchema,
);
export function normalize(raw: string, input: CaseInput): Normalized {
  const out: Normalized = {
    intent: 'INVALID',
    order_info: 'REJECTED',
    dfm_status: 'NOT_EVALUATED',
    validation_errors: [],
    server_issues: [],
    items: [],
    issues: [],
    questions: [],
  };
  let p: Extraction;
  const refs = new Set(input.files.map((f) => f.file_ref));
  try {
    p = parseResponse(raw, input, refs);
  } catch {
    out.validation_errors = ['invalid_response'];
    return out;
  }
  out.intent = p.intent;
  out.issues = p.issues;
  out.questions = p.clarification_questions;
  const problems = out.server_issues;
  const linked = new Set(
    p.items.map((i) => i.file_ref).filter((r) => r !== null),
  );
  if (
    p.intent === 'ORDER_REQUEST' &&
    (!refs.size || [...refs].some((r) => !linked.has(r)) || !p.items.length)
  )
    problems.push({ field: 'item', reason: 'missing_or_unlinked_file' });
  for (const item of p.items)
    out.items.push(normalizeItem(item, input, problems));
  out.order_info = orderInfo(
    p.intent,
    problems.length > 0 || p.issues.length > 0,
  );
  return out;
}
export function goldServerView(gold: Gold, input: CaseInput): Normalized {
  const payload: Extraction = {
    intent: gold.intent,
    items: gold.lines
      .map((g) => ({
        ...g,
        line_ref: g.label,
        raw_fields: {
          material: null,
          quantity: null,
          finishes: null,
          due: null,
        },
      }))
      .map(({ label: _label, ...item }) => item),
    issues: gold.issues.map((i) => ({
      line_ref: i.label,
      file_ref: i.file_ref,
      field: i.field,
      type: i.types[0],
      evidence: null,
    })),
    clarification_questions: [],
  };
  return normalize(JSON.stringify(payload), input);
}

function parseResponse(
  raw: string,
  input: CaseInput,
  refs: Set<string>,
): Extraction {
  const value: unknown = JSON.parse(raw);
  if (!validate(value)) throw new Error('schema_invalid');
  const p = value as Extraction;
  if (refs.size !== input.files.length)
    throw new Error('duplicate file references');
  const lines = new Set(p.items.map((i) => i.line_ref));
  if (lines.size !== p.items.length)
    throw new Error('duplicate line references');
  for (const item of p.items) validateItemReference(item, refs);
  for (const issue of p.issues) validateIssueReference(issue, p, refs, lines);
  for (const question of p.clarification_questions)
    validateQuestionReference(question, p, refs, lines);
  if (
    p.intent === 'NON_ORDER' &&
    (p.items.length || p.issues.length || p.clarification_questions.length)
  )
    throw new Error('NON_ORDER payload');
  return p;
}

function validateItemReference(
  item: Extraction['items'][number],
  refs: Set<string>,
): void {
  if (item.file_ref !== null && !refs.has(item.file_ref))
    throw new Error('unknown file reference');
  if (
    item.due.mode === 'DATE'
      ? !item.due.date || !validDate(item.due.date)
      : item.due.date !== null
  )
    throw new Error('invalid date');
}

function validateIssueReference(
  issue: Extraction['issues'][number],
  p: Extraction,
  refs: Set<string>,
  lines: Set<string>,
): void {
  if (
    (issue.line_ref !== null && !lines.has(issue.line_ref)) ||
    (issue.file_ref !== null && !refs.has(issue.file_ref))
  )
    throw new Error('unknown issue target');
  if (
    issue.line_ref !== null &&
    issue.file_ref !== null &&
    p.items.find((i) => i.line_ref === issue.line_ref)?.file_ref !==
      issue.file_ref
  )
    throw new Error('issue line/file targets disagree');
}

function validateQuestionReference(
  question: Extraction['clarification_questions'][number],
  p: Extraction,
  refs: Set<string>,
  lines: Set<string>,
): void {
  if (
    question.line_refs.some((r) => !lines.has(r)) ||
    question.file_refs.some((r) => !refs.has(r)) ||
    !question.question.trim()
  )
    throw new Error('invalid question');
  if (
    question.line_refs.length &&
    question.file_refs.length &&
    p.items.some(
      (i) =>
        question.line_refs.includes(i.line_ref) &&
        !question.file_refs.includes(i.file_ref ?? ''),
    )
  )
    throw new Error('question line/file targets disagree');
}

function normalizeItem(
  item: Extraction['items'][number],
  input: CaseInput,
  problems: Normalized['server_issues'],
): Normalized['items'][number] {
  const material = policy.materials.find((m) => m.code === item.material);
  const add = (field: string, reason: string) =>
    problems.push({ line_ref: item.line_ref, field, reason });
  for (const field of ['material', 'quantity'] as const)
    if (item[field] === null) add(field, 'missing');
  if (item.file_ref === null) add('item', 'unlinked');
  const f = item.finishes;
  if (unresolvedFinishes(f)) add('finishes', 'unresolved');
  const allowed = material?.finishes_allowed ?? [];
  if (material && f.codes.some((c) => !allowed.includes(c)))
    add('finishes', 'unsupported');
  const requested = item.layer_height_mm;
  let effective: number | null = requested ?? 0.1;
  let source = requested === null ? 'DEFAULT' : 'USER';
  if (!material || !(String(effective) in material.sec_per_layer)) {
    effective = null;
    source = 'UNRESOLVED';
    if (requested !== null)
      add('layer_height_mm', 'unsupported_or_material_unknown');
  }
  if (
    item.due.mode === 'NEEDS_CONFIRMATION' ||
    (item.due.mode === 'DATE' && item.due.date! < input.reference_date)
  )
    add('due', 'needs_confirmation');
  const applied = ['BASIC', 'SUPPORT_REMOVAL'];
  if (material && f.mode === 'specified')
    applied.push(...f.codes.filter((c) => allowed.includes(c)));
  return {
    line_ref: item.line_ref,
    file_ref: item.file_ref,
    material: item.material,
    quantity: item.quantity,
    finishes_mode: f.mode,
    requested_finishes: f.codes.toSorted(compareText),
    applied_finishes: applied.toSorted(compareText),
    requested_layer_height_mm: requested,
    effective_layer_height_mm: effective,
    layer_height_source: source,
    due_mode: item.due.mode,
    due_date: item.due.date,
    raw_fields: item.raw_fields,
  };
}
function orderInfo(intent: Extraction['intent'], hasProblems: boolean): string {
  if (intent === 'NON_ORDER') return 'OUT_OF_SCOPE';
  return hasProblems ? 'NEEDS_CLARIFICATION' : 'READY';
}

function unresolvedFinishes(
  finishes: Extraction['items'][number]['finishes'],
): boolean {
  return (
    finishes.mode === 'needs_confirmation' ||
    (finishes.mode === 'specified' && finishes.codes.length === 0) ||
    (finishes.mode !== 'specified' && finishes.codes.length > 0)
  );
}
