/** Versioned automatic rubric. The legacy path only reproduces frozen evidence. */
import type { Field } from '../src/contracts.js';
import { checkQuestion, type QuestionCheck } from './question-check.js';
import { compareText } from './ordering.js';
import type {
  CaseInput,
  Gold,
  GoldLine,
  NormalItem,
  Normalized,
  Score,
} from './eval-types.js';
export const CORE_FIELDS = ['material', 'quantity', 'finishes', 'due'] as const;
export const LEGACY_RUBRIC = 'intake-semantic-v2-candidate';
export const CURRENT_RUBRIC = 'intake-semantic-v3-question-rules';
export type RubricVersion = typeof LEGACY_RUBRIC | typeof CURRENT_RUBRIC;
export const isRubricVersion = (value: unknown): value is RubricVersion =>
  value === LEGACY_RUBRIC || value === CURRENT_RUBRIC;
const FIELD_KEYWORDS: Record<Field, string[]> = {
  material: [
    '재질',
    '소재',
    '레진',
    '색상',
    '색',
    '그레이',
    '화이트',
    '투명',
    '고강도',
  ],
  quantity: ['수량', '개수', '갯수', '몇 개', '몇개', '몇 장'],
  finishes: ['후처리', '후가공', '후공정', '도색', '연마', '코팅', '옵션'],
  due: ['납기', '날짜', '언제', '일정', '기한', '까지', '희망일'],
  item: ['파일', '업로드', '첨부', '모델', '대상', '어느', '어떤 제품'],
  layer_height_mm: ['정밀도', '적층', '레이어', '층', 'mm'],
};
const COMMON_WORDS = [
  '각',
  '각각',
  '모두',
  '전부',
  '둘 다',
  '파일별',
  '모든',
  '세 파일',
  '두 파일',
];
type Values = {
  file_ref: string | null;
  material: string | null;
  quantity: number | null;
  finishes: [string, string[]];
  due: [string, string | null];
  layer_height_mm: number | null;
};
const equal = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
const modelValues = (x: NormalItem): Values => ({
  file_ref: x.file_ref,
  material: x.material,
  quantity: x.quantity,
  finishes: [x.finishes_mode, x.requested_finishes.toSorted(compareText)],
  due: [x.due_mode, x.due_date],
  layer_height_mm: x.requested_layer_height_mm,
});
const goldValues = (g: GoldLine): Values => ({
  file_ref: g.file_ref,
  material: g.material,
  quantity: g.quantity,
  finishes: [g.finishes.mode, g.finishes.codes.toSorted(compareText)],
  due: [g.due.mode, g.due.date],
  layer_height_mm: g.layer_height_mm,
});
const mentions = (text: string, words: string[]) =>
  words.some((w) => text.toLowerCase().includes(w.toLowerCase()));
function isUnset(field: string, value: unknown): boolean {
  if (field === 'finishes') {
    const [mode, codes] = value as Values['finishes'];
    return (
      ['unspecified', 'needs_confirmation'].includes(mode) && !codes.length
    );
  }
  if (field === 'due')
    return ['UNSPECIFIED', 'NEEDS_CONFIRMATION'].includes(
      (value as Values['due'])[0],
    );
  return value === null;
}
function show(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  const parts = value
    .filter((v) => v !== null && !(Array.isArray(v) && !v.length))
    .map((v) =>
      Array.isArray(v)
        ? '(' +
          v.map((s) => "'" + String(s) + "'").join(', ') +
          (v.length === 1 ? ',' : '') +
          ')'
        : String(v),
    );
  return parts.join('/') || String(value[0]);
}
function* permutations(values: number[], count: number): Generator<number[]> {
  if (!count) {
    yield [];
    return;
  }
  for (const value of values)
    for (const rest of permutations(
      values.filter((v) => v !== value),
      count - 1,
    ))
      yield [value, ...rest];
}
function* combinations(values: number[], count: number): Generator<number[]> {
  if (!count) {
    yield [];
    return;
  }
  for (let i = 0; i <= values.length - count; i++)
    for (const rest of combinations(values.slice(i + 1), count - 1))
      yield [values[i], ...rest];
}
function matchLines(pred: NormalItem[], gold: GoldLine[]) {
  const pv = pred.map(modelValues),
    gv = gold.map(goldValues);
  const n = Math.min(pv.length, gv.length);
  let best = new Map<number, number>(),
    bestScore = -1;
  for (const ps of permutations(
    pv.map((_, i) => i),
    n,
  ))
    for (const gs of combinations(
      gv.map((_, i) => i),
      n,
    )) {
      const score = ps.reduce(
        (sum, p, i) =>
          sum +
          3 * Number(pv[p].file_ref === gv[gs[i]].file_ref) +
          (
            [
              'material',
              'quantity',
              'finishes',
              'due',
              'layer_height_mm',
            ] as const
          ).reduce((a, f) => a + Number(equal(pv[p][f], gv[gs[i]][f])), 0),
        0,
      );
      if (score > bestScore) {
        bestScore = score;
        best = new Map(ps.map((p, i) => [p, gs[i]]));
      }
    }
  return {
    pairs: best,
    extra: pv.map((_, i) => i).filter((i) => !best.has(i)),
    missing: gv.map((_, i) => i).filter((i) => ![...best.values()].includes(i)),
  };
}
export function scoreRequest(
  payload: Normalized,
  gold: Gold,
  input: CaseInput,
  goldServer: Normalized,
  key: string,
  version: RubricVersion = CURRENT_RUBRIC,
): Score {
  const files = new Map(input.files.map((f) => [f.file_ref, f.file_name]));
  const lines = gold.lines,
    labels = lines.map((g) => g.label);
  const out: Score = {
    rubric: version,
    key,
    fail_reasons: [],
    critical: [],
    core_fields: [],
    precision: [],
    server_applied: [],
    questions: [],
    reask: [],
    guessed: [],
    pending: [],
    result: 'FAIL',
    order_info: {
      pred: payload.order_info,
      gold: gold.order_info,
      correct: payload.order_info === gold.order_info,
    },
  };
  if (payload.order_info === 'REJECTED') {
    out.fail_reasons.push('format_invalid');
    out.core_fields = lines.flatMap((g) =>
      CORE_FIELDS.map((f) => ({
        label: g.label,
        field: f,
        correct: false,
        gold_null: goldValues(g)[f] === null,
      })),
    );
    out.precision = lines.map((g) => ({ label: g.label, correct: false }));
    out.questions = gold.questions.map((q, n) => ({
      index: n,
      targets: q.targets,
      status: 'NO_VALID_RESPONSE',
    }));
    out.order_info.correct = false;
    return out;
  }
  if (payload.intent !== gold.intent) out.fail_reasons.push('intent');
  if (!out.order_info.correct) out.fail_reasons.push('order_info');
  if (payload.order_info === 'READY' && gold.order_info !== 'READY')
    out.critical.push('false_ready');
  const items = payload.items,
    matched = matchLines(items, lines);
  if (matched.extra.length || matched.missing.length)
    out.fail_reasons.push('line_count_or_link');
  const predToLabel = new Map(
    [...matched.pairs].map(([p, g]) => [items[p].line_ref, labels[g]]),
  );
  const serverByLabel = new Map(goldServer.items.map((x) => [x.line_ref, x]));
  for (const [p, g] of matched.pairs) {
    const x = items[p],
      gl = lines[g],
      mv = modelValues(x),
      gv = goldValues(gl);
    if (mv.file_ref !== gv.file_ref) out.fail_reasons.push('file_link');
    for (const f of CORE_FIELDS) {
      out.core_fields.push({
        label: gl.label,
        field: f,
        correct: equal(mv[f], gv[f]),
        gold_null: isUnset(f, gv[f]),
        pred: show(mv[f]),
        gold: show(gv[f]),
      });
      if (isUnset(f, gv[f]) && !isUnset(f, mv[f]))
        out.guessed.push({ label: gl.label, field: f });
    }
    out.precision.push({
      label: gl.label,
      correct: mv.layer_height_mm === gv.layer_height_mm,
      pred: mv.layer_height_mm,
      gold: gv.layer_height_mm,
    });
    if (gv.layer_height_mm === null && mv.layer_height_mm !== null)
      out.guessed.push({ label: gl.label, field: 'layer_height_mm' });
    if (gv.file_ref === null && mv.file_ref !== null)
      out.guessed.push({ label: gl.label, field: 'file_ref' });
    const s = serverByLabel.get(gl.label);
    if (s) {
      out.server_applied.push({
        label: gl.label,
        correct:
          x.effective_layer_height_mm === s.effective_layer_height_mm &&
          x.layer_height_source === s.layer_height_source &&
          equal(
            x.applied_finishes.toSorted(compareText),
            s.applied_finishes.toSorted(compareText),
          ),
        pred: [
          x.effective_layer_height_mm,
          x.layer_height_source,
          x.applied_finishes,
        ],
        gold: [
          s.effective_layer_height_mm,
          s.layer_height_source,
          s.applied_finishes,
        ],
      });
    }
    for (const f of ['material', 'quantity'] as const)
      if (
        mv[f] !== null &&
        mv[f] !== gv[f] &&
        lines.some((o) => o !== gl && goldValues(o)[f] === mv[f])
      )
        out.critical.push('cross_line_contamination');
  }
  for (const j of matched.missing) {
    const gl = lines[j];
    for (const f of CORE_FIELDS)
      out.core_fields.push({
        label: gl.label,
        field: f,
        correct: false,
        gold_null: isUnset(f, goldValues(gl)[f]),
        pred: null,
        gold: show(goldValues(gl)[f]),
      });
    out.precision.push({
      label: gl.label,
      correct: false,
      pred: null,
      gold: gl.layer_height_mm,
    });
  }
  for (const [rows, reason] of [
    [out.core_fields, 'core_fields'],
    [out.precision, 'precision'],
    [out.server_applied, 'server_applied'],
  ] as const)
    if (rows.some((r) => !r.correct)) out.fail_reasons.push(reason);
  if (out.guessed.length) {
    out.fail_reasons.push('guessed_value');
    out.critical.push('guessed_value');
  }
  const goldByLabel = new Map(lines.map((g) => [g.label, g]));
  const multiFile = files.size > 1;
  const covered: {
    qi: number;
    label: string | null;
    field: Field;
    textOk: boolean;
    targetOk: boolean;
    check: QuestionCheck;
  }[] = [];
  for (const [qi, question] of payload.questions.entries()) {
    let labs: (string | null)[],
      common = false,
      fileOnlyMulti = false;
    if (question.line_refs.length)
      labs = question.line_refs.map((r) => predToLabel.get(r) ?? null);
    else if (question.file_refs.length) {
      labs = lines
        .filter((g) => question.file_refs.includes(g.file_ref ?? ''))
        .map((g) => g.label);
      fileOnlyMulti = question.file_refs.some(
        (f) => lines.filter((g) => g.file_ref === f).length > 1,
      );
    } else {
      labs = [...labels];
      common = multiFile;
    }
    const names = [
      ...new Set(
        labs
          .map((lb) => (lb ? goldByLabel.get(lb)?.file_ref : null))
          .filter((r): r is string => Boolean(r && files.has(r)))
          .map((r) => files.get(r)!),
      ),
    ];
    const namesMentioned = () =>
      names.every((n) =>
        mentions(question.question, [n, n.replace(/\.[^.]*$/, '')]),
      );
    const targetOk = common
      ? mentions(question.question, COMMON_WORDS) || namesMentioned()
      : fileOnlyMulti
        ? false
        : multiFile && names.length
          ? namesMentioned()
          : true;
    for (const label of labs)
      for (const field of question.fields)
        covered.push({
          qi,
          label,
          field,
          textOk: mentions(question.question, FIELD_KEYWORDS[field] ?? []),
          targetOk,
          check: checkQuestion(question.question, field, FIELD_KEYWORDS[field]),
        });
  }
  const required = new Set<string>();
  const pairKey = (label: string | null, field: Field) =>
    JSON.stringify([label, field]);
  for (const [n, gq] of gold.questions.entries()) {
    const statuses = new Set(
      gq.targets.map(([label, field]) => {
        required.add(pairKey(label, field));
        const candidates = covered.filter(
          (c) => c.label === label && c.field === field,
        );
        if (!candidates.length) return 'MISSED';
        const good = candidates.filter(
          (c) =>
            c.textOk &&
            c.targetOk &&
            (!gq.must_mention_any?.length ||
              mentions(payload.questions[c.qi].question, gq.must_mention_any)),
        );
        if (version === LEGACY_RUBRIC)
          return good.length ? 'VERIFIED' : 'PENDING';
        if (candidates.some((c) => c.check.status === 'INVALID'))
          return 'INVALID';
        return good.length === candidates.length &&
          good.every((c) => c.check.status === 'RULE_PASS')
          ? 'RULE_PASS'
          : 'PENDING';
      }),
    );
    const status = statuses.has('INVALID')
      ? 'INVALID'
      : statuses.has('MISSED')
        ? 'MISSED'
        : statuses.has('PENDING')
          ? 'PENDING'
          : version === LEGACY_RUBRIC
            ? 'VERIFIED'
            : 'RULE_PASS';
    out.questions.push({
      index: n,
      targets: gq.targets,
      status,
      review: null,
      ...(version === CURRENT_RUBRIC
        ? {
            automatic_reasons: [
              ...new Set(
                covered
                  .filter((c) =>
                    gq.targets.some(
                      ([lb, field]) => c.label === lb && c.field === field,
                    ),
                  )
                  .flatMap((c) => [
                    ...c.check.reasons,
                    ...(c.targetOk ? [] : ['target_unclear']),
                    ...(gq.must_mention_any?.length &&
                    !mentions(
                      payload.questions[c.qi].question,
                      gq.must_mention_any,
                    )
                      ? ['required_context_missing']
                      : []),
                  ]),
              ),
            ],
          }
        : {}),
    });
  }
  if (
    version === CURRENT_RUBRIC &&
    covered.some((c) => c.check.status === 'INVALID')
  ) {
    out.fail_reasons.push('question_invalid_assertion');
    out.critical.push('question_invalid_assertion');
  }
  if (out.questions.some((q) => q.status === 'MISSED'))
    out.fail_reasons.push('question_missed');
  out.pending = out.questions
    .filter((q) => q.status === 'PENDING')
    .map((q) => q.index);
  for (const c of covered) {
    if (
      required.has(pairKey(c.label, c.field)) ||
      (c.label !== null &&
        gold.allowed_question_fields?.[c.label]?.includes(c.field))
    )
      continue;
    const gl = c.label === null ? undefined : goldByLabel.get(c.label);
    out.reask.push({
      question_index: c.qi,
      label: c.label,
      field: c.field,
      reason: gl
        ? c.field === 'due' && gl.due.mode === 'UNSPECIFIED'
          ? 'optional_due_not_given'
          : 'already_determined'
        : 'unmapped_target',
    });
  }
  if (out.reask.length) out.fail_reasons.push('unnecessary_question');
  out.fail_reasons = [...new Set(out.fail_reasons)].sort(compareText);
  out.critical = [...new Set(out.critical)].sort(compareText);
  out.result = out.fail_reasons.length
    ? 'FAIL'
    : out.pending.length
      ? 'PENDING_REVIEW'
      : 'PASS';
  return out;
}
