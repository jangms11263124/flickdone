/** Real evaluation. Generation reads inputs/meta only; gold is loaded by score.ts afterwards. */
import {
  readFileSync,
  mkdirSync,
  writeFileSync,
  appendFileSync,
} from 'node:fs';
import { resolve, relative } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import {
  DATASET,
  ROOT,
  policy,
  rawSchema,
  servicePrompt,
  toServerSchema,
} from '../src/assets.js';
import { IntakeService } from '../src/service.js';
import { Store } from '../src/store.js';
import { QwenProvider } from '../src/model.js';
import { parseExtraction } from '../src/validation.js';
import type { ModelResult, Extraction } from '../src/contracts.js';
import type { InputRow, MetaRow, ResponseRow } from './eval-types.js';
import { AppError, PROMPT_VERSION } from '../src/contracts.js';

const hash = (value: string | Buffer) =>
  createHash('sha256').update(value).digest('hex');
const sourceFiles = [
  'src/model.ts',
  'src/service.ts',
  'src/assets.ts',
  'src/contracts.ts',
  'src/validation.ts',
  'src/proposal-conflicts.ts',
  'assets/service-prompt-r5.md',
  'assets/extraction-candidate-schema.json',
  'assets/aliases.json',
  'assets/pricing-policy.json',
  'tools/evaluate.ts',
  'dist/tools/evaluate.js',
  'dist/src/proposal-conflicts.js',
  ...['model', 'service', 'assets', 'contracts', 'validation'].map(
    (name) => `dist/src/${name}.js`,
  ),
];
const sourceHashes = () =>
  Object.fromEntries(
    sourceFiles.map((name) => [name, hash(readFileSync(resolve(ROOT, name)))]),
  );
const readJsonl = <T>(name: string): T[] =>
  readFileSync(resolve(DATASET, name), 'utf8')
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);
const inputs = readJsonl<InputRow>('inputs.jsonl');
const onlyIds = new Set(
  (process.env.AI_MVP_CASE_IDS ?? '').split(',').filter(Boolean),
);
if (onlyIds.size)
  inputs.splice(
    0,
    inputs.length,
    ...inputs.filter((row) => onlyIds.has(row.case_id)),
  );
if (
  !inputs.length ||
  [...onlyIds].some((id) => !inputs.some((row) => row.case_id === id))
)
  throw new Error('평가 case ID를 확인해주세요.');
const meta = new Map(
  readJsonl<MetaRow>('meta.jsonl').map((row) => [row.case_id, row]),
);
inputs.sort(
  (a, b) =>
    Number(meta.get(b.case_id)!.split === 'smoke') -
      Number(meta.get(a.case_id)!.split === 'smoke') ||
    a.case_id.localeCompare(b.case_id),
);
const maxCalls = Number(process.env.AI_MVP_MAX_MODEL_CALLS ?? 80);
if (!Number.isInteger(maxCalls) || maxCalls < 1 || maxCalls > 80)
  throw new Error('평가 호출 상한은 1~80회입니다.');
const provider = new QwenProvider(
  process.env.AI_MVP_ENABLE_MODEL === '1',
  maxCalls,
);
if (!provider.enabled) throw new Error('AI_MVP_ENABLE_MODEL=1이 필요합니다.');
const runId =
  'live-' +
  new Date().toISOString().replace(/[:.]/g, '-') +
  '-' +
  randomUUID().slice(0, 6);
const out = resolve(ROOT, 'evaluation/runs', runId);
mkdirSync(out, { recursive: true });
const store = new Store(resolve(out, 'experiment.sqlite'));
const service = new IntakeService(store, provider);
const rows: ResponseRow[] = [];
type Manifest = {
  runId: string;
  promptVersion: string;
  startedAt: string;
  status: string;
  realModel: boolean;
  expectedCases: number;
  caseIds: string[];
  maxCalls: number;
  generationSettings: Record<string, unknown>;
  casesReviewedByHuman: number;
  storage: string;
  sha256: Record<string, string>;
  promptSha256: string;
  validationSchemaSha256: string;
  wireSchemaSha256: string;
  inputSha256: string;
  policySha256: string;
  stopReason?: string | null;
  finishedAt?: string;
  caseCount?: number;
  calls?: number;
  sourcesUnchanged?: boolean;
  sqliteLogCount?: number;
};
const manifest: Manifest = {
  runId,
  promptVersion: PROMPT_VERSION,
  startedAt: new Date().toISOString(),
  status: 'RUNNING',
  realModel: true,
  expectedCases: inputs.length,
  caseIds: inputs.map((row) => row.case_id),
  maxCalls,
  generationSettings: {
    temperature: 0,
    top_p: 0.9,
    max_tokens: 3000,
    enable_thinking: false,
  },
  casesReviewedByHuman: 0,
  storage: 'SQLite evaluation only',
  sha256: sourceHashes(),
  promptSha256: hash(servicePrompt),
  validationSchemaSha256: hash(JSON.stringify(rawSchema)),
  wireSchemaSha256: hash(JSON.stringify(toServerSchema(rawSchema))),
  inputSha256: hash(readFileSync(resolve(DATASET, 'inputs.jsonl'))),
  policySha256: hash(JSON.stringify(policy)),
};
const saveManifest = () =>
  writeFileSync(
    resolve(out, 'manifest.json'),
    JSON.stringify(manifest, null, 2),
  );
saveManifest();
writeFileSync(resolve(out, 'responses.jsonl'), '');
try {
  for (const row of inputs) {
    if (provider.calls >= maxCalls) {
      manifest.stopReason = 'MODEL_CALL_LIMIT';
      break;
    }
    const callsBefore = provider.calls;
    const inp = row.input;
    const draft = service.create(
      (inp.files ?? []).map((file) => ({
        fileId: file.file_ref,
        fileName: file.file_name,
        unit:
          file.unit.toLowerCase() === 'inch'
            ? ('INCH' as const)
            : ('MM' as const),
      })),
      inp.reference_datetime,
    );
    const context = { draft, text: inp.user_text, policy };
    let response: ModelResult | null = null;
    let error: string | null = null;
    let validationErrors: string[] = [];
    let parsed: Extraction | null = null;
    const caseStarted = performance.now();
    let attempts = 0;
    for (let attempt = 0; attempt < 2; attempt++) {
      const started = performance.now();
      let valid = false;
      response = null;
      attempts++;
      try {
        response = await provider.extract(context, attempt, validationErrors);
        parsed = parseExtraction(response.rawOutput, context);
        valid = true;
        error = null;
        validationErrors = [];
      } catch (failure) {
        error = failure instanceof AppError ? failure.code : 'MODEL_ERROR';
        validationErrors = [
          failure instanceof AppError
            ? failure.message
            : '응답을 검증할 수 없습니다.',
        ];
      }
      const latencyMs = Math.round(performance.now() - started);
      store.log({
        quoteNo: draft.quoteNo,
        kind: 'EVALUATION',
        round: 0,
        attempt: attempt + 1,
        promptVersion: PROMPT_VERSION,
        model: response?.model ?? 'unavailable',
        latencyMs,
        inputText: inp.user_text,
        output: response?.rawOutput ?? '',
        valid,
        error: error ?? undefined,
      });
      appendFileSync(
        resolve(out, 'attempts.jsonl'),
        JSON.stringify({
          case_id: row.case_id,
          attempt: attempt + 1,
          raw_output: response?.rawOutput ?? null,
          model: response?.model ?? null,
          latency_ms: latencyMs,
          schema_valid: valid,
          error,
          validation_errors: validationErrors,
        }) + '\n',
      );
      if (
        valid ||
        ['MODEL_CALL_LIMIT', 'MODEL_DISABLED', 'MODEL_NOT_CONFIGURED'].includes(
          error ?? '',
        )
      )
        break;
    }
    rows.push({
      case_id: row.case_id,
      split: meta.get(row.case_id)!.split,
      raw_output: response?.rawOutput ?? null,
      model: response?.model ?? null,
      latency_ms: response?.latencyMs ?? null,
      total_latency_ms: Math.round(performance.now() - caseStarted),
      attempts,
      error,
      schema_valid: !!parsed,
      real_model_call: provider.calls > callsBefore,
    });
    writeFileSync(
      resolve(out, 'responses.jsonl'),
      rows.map((r) => JSON.stringify(r)).join('\n') + '\n',
    );
    console.log(
      JSON.stringify({
        case_id: row.case_id,
        schema_valid: !!parsed,
        latency_ms: response?.latencyMs,
        calls: provider.calls,
        error,
      }),
    );
    if (error === 'MODEL_CALL_LIMIT' || (rows.length === 1 && !parsed)) {
      manifest.stopReason = error;
      break;
    }
  }
  manifest.status = rows.length === inputs.length ? 'COMPLETED' : 'INCOMPLETE';
} catch (failure) {
  manifest.status = 'INCOMPLETE';
  manifest.stopReason =
    failure instanceof AppError ? failure.code : 'EVALUATION_INTERRUPTED';
  throw failure;
} finally {
  manifest.finishedAt = new Date().toISOString();
  manifest.caseCount = rows.length;
  manifest.calls = provider.calls;
  manifest.sourcesUnchanged =
    JSON.stringify(manifest.sha256) === JSON.stringify(sourceHashes());
  if (!manifest.sourcesUnchanged) manifest.status = 'INVALID_SOURCE_CHANGED';
  manifest.sqliteLogCount = Number(
    store.db.prepare('SELECT COUNT(*) AS n FROM ai_call_logs').get()!.n,
  );
  saveManifest();
  store.close();
  writeFileSync(
    resolve(ROOT, 'evaluation/latest-run.txt'),
    relative(ROOT, out),
  );
  // Gold is loaded only after generation has ended, including interrupted runs.
  const { scoreRun } = await import('./score.js');
  scoreRun(out, true);
}
console.log(
  JSON.stringify({
    output: out,
    calls: provider.calls,
    cases: rows.length,
    status: manifest.status,
  }),
);
