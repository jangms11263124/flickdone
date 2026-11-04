import type { Extraction, IntakeInput } from './intake.types';
import { aliases } from './intake-assets';

/** 후공정 코드는 표시 언어와 무관한 기존 UTF-16 순서로 비교한다. */
function compareFinishCodes(left: string, right: string): number {
  if (left === right) return 0;
  if (left < right) return -1;
  return 1;
}

/** 참조·근거 모순은 재시도한다. 업무상 누락·미지원 조건은 보류하고 질문한다. */
export function validateExtraction(
  raw: Extraction,
  input: IntakeInput,
): string[] {
  const errors: string[] = [];
  const refs = new Set<string>();
  const source = [
    input.text,
    ...input.history.map((h) => h.answer),
    ...(input.specPages ?? []).map((page) => page.text),
  ].join('\n');
  for (const line of raw.items) {
    if (refs.has(line.line_ref)) errors.push('DUPLICATE_LINE');
    refs.add(line.line_ref);
    const current = input.items.find(
      (item) => `ITEM-${item.itemNo}` === line.line_ref,
    );
    const localIssues = raw.issues.filter(
      (issue) =>
        issue.line_ref === line.line_ref ||
        (!issue.line_ref && issue.file_ref === line.file_ref),
    );
    const context: LineContext = { line, input, current, localIssues, source };
    references(context, errors);
    evidence(context, errors);
    currentValues(context, errors);
    layerAndFinishes(context, errors);
    due(context, errors);
    droppedSelections(context, errors);
    confirmations(context, errors);
    contradictions(context, errors);
  }
  for (const issue of raw.issues) {
    if (issue.line_ref && !refs.has(issue.line_ref))
      errors.push('UNKNOWN_ISSUE_LINE');
  }
  for (const question of raw.clarification_questions) {
    validateQuestion(question, raw, input, refs, errors);
  }
  if (
    raw.intent === 'NON_ORDER' &&
    (raw.items.length ||
      raw.issues.length ||
      raw.clarification_questions.length)
  )
    errors.push('NON_ORDER_CONTRADICTION');
  if (
    raw.intent === 'ORDER_REQUEST' &&
    input.items.some((item) => !refs.has(`ITEM-${item.itemNo}`))
  )
    errors.push('OMITTED_CURRENT_ITEM');
  // 재질·수량도 문제도 없는 NEW 라인은 고객이 요청하지 않은 빈 품목이다 (S15P31D110-250, NEW-D-T07a)
  if (
    raw.items.some(
      (line) =>
        line.line_ref.startsWith('NEW-') &&
        line.material === null &&
        line.quantity === null &&
        !raw.issues.some((issue) => issue.line_ref === line.line_ref),
    )
  )
    errors.push('EMPTY_NEW_LINE');
  return [...new Set(errors)];
}

type Line = Extraction['items'][number];
type LineContext = {
  line: Line;
  input: IntakeInput;
  current: IntakeInput['items'][number] | undefined;
  localIssues: Extraction['issues'];
  source: string;
};

function references(context: LineContext, errors: string[]): void {
  const { line, input, current } = context;
  if (line.line_ref.startsWith('ITEM-') && !current)
    errors.push('UNKNOWN_ITEM');
  if (current && current.fileRef !== line.file_ref)
    errors.push('FILE_REASSIGNMENT');
  if (
    line.file_ref &&
    !input.items.some((item) => item.fileRef === line.file_ref)
  )
    errors.push('UNKNOWN_FILE');
  if (line.material && !input.materials.some((m) => m.code === line.material))
    errors.push('UNKNOWN_MATERIAL');
  if (
    line.finishes.codes.some(
      (code) => !input.finishes.some((f) => f.code === code),
    )
  )
    errors.push('UNKNOWN_FINISH');
  if (new Set(line.finishes.codes).size !== line.finishes.codes.length)
    errors.push('DUPLICATE_FINISH');
}

function evidence(context: LineContext, errors: string[]): void {
  const { line, current, source } = context;
  for (const evidence of Object.values(line.raw_fields)) {
    if (evidence && !source.includes(evidence))
      errors.push('UNSUPPORTED_EVIDENCE');
  }
  if (
    line.material &&
    line.material !== current?.current.materialCode &&
    !line.raw_fields.material
  )
    errors.push('MATERIAL_WITHOUT_EVIDENCE');
  if (
    line.quantity &&
    line.quantity !== current?.current.quantity &&
    !line.raw_fields.quantity
  )
    errors.push('QUANTITY_WITHOUT_EVIDENCE');
}

function currentValues(context: LineContext, errors: string[]): void {
  const { line, input, current } = context;
  // An empty option list is not an explicit refusal. A cited spec may fill that initial blank,
  // while a nonempty customer selection still requires a correction in the latest answer.
  const finishQuote = line.raw_fields.finishes;
  const initialSpecFinish =
    current?.current.finishCodes.length === 0 &&
    finishQuote !== null &&
    finishQuote.length > 0 &&
    input.specPages?.some((page) => page.text.includes(finishQuote));
  if (
    current?.current.materialCode &&
    line.material &&
    line.material !== current.current.materialCode &&
    !input.text.includes(line.raw_fields.material ?? '\u0000')
  )
    errors.push('STALE_MATERIAL_OVERRIDE');
  if (
    current?.current.quantity &&
    line.quantity &&
    line.quantity !== current.current.quantity &&
    !input.text.includes(line.raw_fields.quantity ?? '\u0000')
  )
    errors.push('STALE_QUANTITY_OVERRIDE');
  if (
    current &&
    ['specified', 'explicit_none'].includes(line.finishes.mode) &&
    JSON.stringify(line.finishes.codes) !==
      JSON.stringify(current.current.finishCodes) &&
    !initialSpecFinish &&
    !input.text.includes(line.raw_fields.finishes ?? '\u0000')
  )
    errors.push('STALE_FINISH_OVERRIDE');
}

function layerAndFinishes(context: LineContext, errors: string[]): void {
  const { line, input, current } = context;
  if (
    line.layer_height_mm !== null &&
    line.layer_height_mm !== current?.current.layerHeightMm &&
    !mentionsRequestedLayer(input.text)
  )
    errors.push('LAYER_WITHOUT_REQUEST');
  if (
    line.finishes.mode === 'specified' &&
    !line.raw_fields.finishes &&
    (!current ||
      JSON.stringify([...line.finishes.codes].sort(compareFinishCodes)) !==
        JSON.stringify(
          [...current.current.finishCodes].sort(compareFinishCodes),
        ))
  )
    errors.push('FINISH_WITHOUT_EVIDENCE');
}

/** 정밀·적층·레이어 또는 숫자 뒤 공백(선택)과 mm가 있으면 두께 요청으로 본다. */
function mentionsRequestedLayer(text: string): boolean {
  if (/정밀|적층|레이어/.test(text)) return true;
  let cursor = 0;
  while (cursor < text.length) {
    if (!/\d/.test(text.charAt(cursor))) {
      cursor++;
      continue;
    }
    let unit = cursor + 1;
    while (unit < text.length && /\s/.test(text.charAt(unit))) unit++;
    if (text.slice(unit, unit + 2).toLowerCase() === 'mm') return true;
    cursor = unit;
  }
  return false;
}

function due(context: LineContext, errors: string[]): void {
  const { line, input } = context;
  if (
    line.due.mode === 'DATE' &&
    (!line.due.date || line.due.date < input.today || !line.raw_fields.due)
  )
    errors.push('INVALID_DUE');
  if (line.due.mode !== 'DATE' && line.due.date !== null)
    errors.push('INCONSISTENT_DUE');
  if (line.finishes.mode !== 'specified' && line.finishes.codes.length > 0)
    errors.push('INCONSISTENT_FINISH');
}

function droppedSelections(context: LineContext, errors: string[]): void {
  const { line, input, localIssues } = context;
  const compact = (text: string) =>
    text.normalize('NFKC').toLocaleLowerCase().replace(/\s/g, '');
  const materialQuote = compact(line.raw_fields.material ?? '');
  const explicitMaterial = Object.entries(aliases.materials).find(
    ([code, names]) =>
      [code, ...names].some((name) => compact(name) === materialQuote),
  );
  if (
    line.material === null &&
    explicitMaterial &&
    input.materials.some((material) => material.code === explicitMaterial[0]) &&
    !localIssues.some((issue) => issue.field === 'material')
  )
    errors.push('DROPPED_EXPLICIT_MATERIAL');
  // 새로 고른 재질은 원문에 승인 별칭·정책 재질 이름·코드가 있어야 한다. '말랑한'처럼 목록에 없는
  // 성질 표현을 비슷한 재질로 추측하지 않는다 (S15P31D110-250, 117 HO-117-06)
  if (
    line.material &&
    line.material !== context.current?.current.materialCode &&
    materialQuote &&
    ![
      line.material,
      ...(aliases.materials[line.material] ?? []),
      ...input.materials
        .filter((material) => material.code === line.material)
        .map((material) => material.name),
    ].some((name) => materialQuote.includes(compact(name)))
  )
    errors.push('UNAPPROVED_MATERIAL_EXPRESSION');
  const requestedFinish = Object.values(aliases.finishes)
    .flat()
    .some((name) =>
      compact(line.raw_fields.finishes ?? '').includes(compact(name)),
    );
  // 확인 필요(needs_confirmation)는 모순·모호한 후공정에만 쓴다. 명확히 요청한 미지원 후공정은
  // 코드를 보존하고 unsupported로 남겨야 재질 대안 선택지가 생긴다 (S15P31D110-250, NEW-D-T06b)
  const undecidedFinish = localIssues.some(
    (issue) =>
      issue.field === 'finishes' &&
      (issue.type === 'conflict' || issue.type === 'ambiguous'),
  );
  if (
    requestedFinish &&
    line.finishes.codes.length === 0 &&
    (line.finishes.mode === 'specified' ||
      (line.finishes.mode === 'needs_confirmation' && !undecidedFinish))
  )
    errors.push('DROPPED_REQUESTED_FINISH');
}

function confirmations(context: LineContext, errors: string[]): void {
  const { line, localIssues } = context;
  if (line.finishes.mode === 'explicit_none' && !line.raw_fields.finishes)
    errors.push('FINISH_CLEAR_WITHOUT_EVIDENCE');
  if (
    line.finishes.mode === 'needs_confirmation' &&
    !localIssues.some((issue) => issue.field === 'finishes')
  )
    errors.push('MISSING_FINISH_ISSUE');
  if (
    line.due.mode === 'NEEDS_CONFIRMATION' &&
    !localIssues.some((issue) => issue.field === 'due')
  )
    errors.push('MISSING_DUE_ISSUE');
}

function contradictions(context: LineContext, errors: string[]): void {
  const { line, localIssues } = context;
  for (const issue of localIssues) {
    validateContradiction(line, issue, errors);
  }
}

function validateContradiction(
  line: Line,
  issue: Extraction['issues'][number],
  errors: string[],
): void {
  if (
    issue.field === 'finishes' &&
    issue.type === 'conflict' &&
    (line.finishes.mode !== 'needs_confirmation' ||
      line.finishes.codes.length > 0)
  )
    errors.push('FINISH_CONTRADICTION');
  if (['missing', 'invalid', 'ambiguous', 'conflict'].includes(issue.type)) {
    if (issue.field === 'material' && line.material !== null)
      errors.push('MATERIAL_CONTRADICTION');
    if (issue.field === 'quantity' && line.quantity !== null)
      errors.push('QUANTITY_CONTRADICTION');
    if (issue.field === 'due' && line.due.mode === 'DATE')
      errors.push('DUE_CONTRADICTION');
  }
}

function validateQuestion(
  question: Extraction['clarification_questions'][number],
  raw: Extraction,
  input: IntakeInput,
  refs: Set<string>,
  errors: string[],
): void {
  if (question.line_refs.some((ref) => !refs.has(ref)))
    errors.push('UNKNOWN_QUESTION_LINE');
  if (
    question.file_refs.some(
      (ref) => !input.items.some((item) => item.fileRef === ref),
    )
  )
    errors.push('UNKNOWN_QUESTION_FILE');
  if (
    question.line_refs.length > 0 &&
    question.file_refs.some(
      (ref) =>
        !raw.items.some(
          (line) =>
            question.line_refs.includes(line.line_ref) && line.file_ref === ref,
        ),
    )
  )
    errors.push('QUESTION_FILE_MISMATCH');
}
