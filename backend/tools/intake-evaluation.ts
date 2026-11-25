/**
 * 117 최종 고정 사례 평가 (정의서 F1-03·F1-05, 10·11장). 운영 BE의 주문 해석 경로
 * (AiIntakeService.parseOrderRequest → QwenIntakeProvider → 스키마·의미 검증 → 1회 재시도)를
 * AI/ai_mvp 평가 사례에 그대로 돌리고, 결과를 ai_mvp 채점기(score)가 읽는 형식으로 남긴다.
 *
 *   # 실제 Qwen (AI_MVP_ENABLE_MODEL=1, 사례당 최대 2회 호출)
 *   node --env-file=../.env -r ts-node/register tools/intake-evaluation.ts --live --out <새 폴더> [--dataset <폴더>]
 *   # 모델 없이 정답을 그대로 출력해 채점 경로·정답 형식만 확인 (성적 아님)
 *   node -r ts-node/register tools/intake-evaluation.ts --gold-echo --out <새 폴더> [--dataset <폴더>]
 *   # 채점 (저장소 루트에서)
 *   AI_MVP_DATASET_DIR=<같은 폴더> pnpm --filter ai-intake-mvp score <같은 결과 폴더>
 *
 * 정답(gold)은 모델 입력에 넣지 않는다. 정책은 평가용 스냅샷(ai_mvp assets/pricing-policy.json)을
 * 운영 quote-intake.service와 같은 규칙으로 바꿔 쓴다(필수 아닌 활성 후공정, 재질별 허용 관계, 장비 적층 높이).
 * 출력에는 고객 원문(합성)과 모델 원출력이 들어 있다. 키·주소는 남기지 않는다.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AiIntakeService } from '../src/ai/intake.service';
import {
  PROMPT_VERSION,
  type Extraction,
  type IntakeInput,
} from '../src/ai/intake.types';
import { QwenIntakeProvider } from '../src/ai/qwen-intake.provider';

const repo = resolve(__dirname, '../..');
const mvp = resolve(repo, 'AI/ai_mvp');
export const DEFAULT_DATASET = resolve(mvp, 'evaluation/datasets');
const POLICY = resolve(mvp, 'assets/pricing-policy.json');

type InputFile = { file_ref: string; file_name: string };
export type CaseInput = {
  user_text: string;
  reference_date: string;
  files: InputFile[];
};
type GoldLine = {
  label: string;
  file_ref: string | null;
  material: string | null;
  quantity: number | null;
  layer_height_mm: number | null;
  finishes: Extraction['items'][number]['finishes'];
  due: Extraction['items'][number]['due'];
};
export type Gold = {
  intent: Extraction['intent'];
  lines: GoldLine[];
  issues: {
    label: string;
    file_ref: string | null;
    field: string;
    types: string[];
  }[];
  questions: { targets: [string, string][]; must_mention_any?: string[] }[];
};
type PolicyFile = {
  policy_version: string;
  machine_profiles: { code: string; layer_heights_mm: number[] }[];
  materials: {
    code: string;
    name: string;
    sec_per_layer: Record<string, number>;
    finishes_allowed: string[];
    active: boolean;
  }[];
  finishes: { code: string; name: string; required: boolean }[];
  review_rules: { keywords: string[]; prohibited_keywords: string[] };
};

const readJsonl = <T>(path: string): T[] =>
  readFileSync(path, 'utf8')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as T);

/** quote-intake.service의 정책 변환과 같은 규칙. 기본 장비는 첫 장비 */
export function policyContext(policy: PolicyFile) {
  const machine = policy.machine_profiles[0];
  if (!machine) throw new Error('평가 정책에 장비가 없습니다');
  const optional = policy.finishes.filter((finish) => !finish.required);
  return {
    version: policy.policy_version,
    materials: policy.materials
      .filter((material) => material.active)
      .map((material) => ({
        code: material.code,
        name: material.name,
        layerHeightsMm: Object.keys(material.sec_per_layer)
          .map(Number)
          .filter((height) => machine.layer_heights_mm.includes(height)),
        allowedFinishCodes: optional
          .filter((finish) => material.finishes_allowed.includes(finish.code))
          .map((finish) => finish.code),
      })),
    finishes: optional.map(({ code, name }) => ({ code, name })),
    keywords: {
      caution: policy.review_rules.keywords,
      prohibited: policy.review_rules.prohibited_keywords,
    },
  };
}
type Context = ReturnType<typeof policyContext>;

/** 첫 요청(회차 1, 기존 옵션 없음). 파일 참조는 평가 사례의 FILE-n을 그대로 쓴다 */
export function intakeInput(input: CaseInput, context: Context): IntakeInput {
  return {
    text: input.user_text,
    today: input.reference_date,
    items: input.files.map((file, index) => ({
      itemNo: index + 1,
      fileName: file.file_name,
      fileRef: file.file_ref,
      current: {
        materialCode: null,
        quantity: null,
        finishCodes: [],
        layerHeightMm: null,
      },
    })),
    history: [],
    materials: context.materials,
    finishes: context.finishes,
    keywords: context.keywords,
  };
}

/** 채점 경로 확인용: 정답을 모델 출력 형식으로 옮긴다. 성적으로 쓰지 않는다 */
export function goldEcho(gold: Gold): Extraction {
  const ref = (label: string) => `ITEM-${label.replace(/^G/, '')}`;
  return {
    intent: gold.intent,
    items: gold.lines.map((line) => ({
      line_ref: ref(line.label),
      file_ref: line.file_ref,
      material: line.material,
      quantity: line.quantity,
      layer_height_mm: line.layer_height_mm,
      finishes: line.finishes,
      due: line.due,
      raw_fields: { material: null, quantity: null, finishes: null, due: null },
    })),
    issues: gold.issues.map((issue) => ({
      field: issue.field as Extraction['issues'][number]['field'],
      type: issue.types[0] as Extraction['issues'][number]['type'],
      evidence: null,
      line_ref: ref(issue.label),
      file_ref: issue.file_ref,
    })),
    clarification_questions: gold.questions.map((question) => ({
      fields: [...new Set(question.targets.map(([, field]) => field))].map(
        (field) =>
          field as Extraction['clarification_questions'][number]['fields'][number],
      ),
      question: `${question.must_mention_any?.[0] ?? ''} ${[
        ...new Set(question.targets.map(([, field]) => field)),
      ].join(', ')} 확인이 필요해요.`.trim(),
      line_refs: [...new Set(question.targets.map(([label]) => ref(label)))],
      file_refs: [],
    })),
  };
}

class GoldEcho {
  constructor(private readonly golds: Map<string, Gold>) {}
  result(caseId: string) {
    const gold = this.golds.get(caseId);
    if (!gold) throw new Error('GOLD_MISSING');
    const rawOutput = JSON.stringify(goldEcho(gold));
    return {
      rawOutput,
      manualInputRequired: false,
      attempts: [
        {
          attemptNo: 1,
          rawOutput,
          model: 'gold-echo',
          latencyMs: 0,
          schemaValid: true,
          error: null,
        },
      ],
    };
  }
}

/** QwenIntakeProvider가 읽는 설정만 환경변수에서 읽는다. 값은 출력하지 않는다 */
function envConfig(maxCalls: number) {
  const values: Record<string, string | number | undefined> = {
    AI_MVP_ENABLE_MODEL: process.env.AI_MVP_ENABLE_MODEL ?? '0',
    QWEN_BASE_URL: process.env.QWEN_BASE_URL,
    QWEN_API_KEY: process.env.QWEN_API_KEY,
    QWEN_MODEL: process.env.QWEN_MODEL || 'qwen3.8-27b',
    AI_MVP_MAX_MODEL_CALLS: maxCalls,
    AI_MODEL_CALL_LIMIT_MODE: 'cumulative',
    AI_MVP_MODEL_TIMEOUT_MS: Number(
      process.env.AI_MVP_MODEL_TIMEOUT_MS || 25000,
    ),
  };
  return { get: (key: string) => values[key] };
}

const sha256 = (path: string) =>
  createHash('sha256')
    .update(readFileSync(path, 'utf8').replaceAll('\r\n', '\n'))
    .digest('hex');

type CaseResult =
  | ReturnType<GoldEcho['result']>
  | Awaited<ReturnType<AiIntakeService['parseOrderRequest']>>;

/** LIVE는 운영 해석 서비스를, GOLD_ECHO는 정답을 그대로 돌려주는 채점 확인용 응답기를 만든다 */
function evaluator(
  mode: 'LIVE' | 'GOLD_ECHO',
  dataset: string,
  maxCalls: number,
): { echo?: GoldEcho; service?: AiIntakeService } {
  if (mode === 'LIVE') {
    if (process.env.AI_MVP_ENABLE_MODEL !== '1')
      throw new Error('실제 호출은 AI_MVP_ENABLE_MODEL=1이 필요합니다');
    return {
      service: new AiIntakeService(
        new QwenIntakeProvider(
          envConfig(maxCalls) as unknown as ConstructorParameters<
            typeof QwenIntakeProvider
          >[0],
        ),
      ),
    };
  }
  // 정답은 이 모드에서만, 출력 형식 확인용으로 읽는다
  return {
    echo: new GoldEcho(
      new Map(
        readJsonl<{ case_id: string; gold: Gold }>(
          resolve(dataset, 'gold.jsonl'),
        ).map((row) => [row.case_id, row.gold]),
      ),
    ),
  };
}

/** attempts.jsonl에 쓸 시도별 줄 */
function attemptLines(
  caseId: string,
  split: string | undefined,
  result: CaseResult,
) {
  return result.attempts.map((attempt) =>
    JSON.stringify({
      case_id: caseId,
      split,
      attempt: attempt.attemptNo,
      raw_output: attempt.rawOutput || null,
      model: attempt.model,
      latency_ms: attempt.latencyMs,
      schema_valid: attempt.schemaValid,
      error: attempt.error,
    }),
  );
}

/** responses.jsonl에 쓸 사례별 줄. 수동 입력이면 마지막 시도의 출력·오류를 남긴다 */
function responseLine(
  caseId: string,
  split: string | undefined,
  result: CaseResult,
  total: number,
  mode: 'LIVE' | 'GOLD_ECHO',
) {
  const last = result.attempts.at(-1);
  return JSON.stringify({
    case_id: caseId,
    split,
    raw_output: result.manualInputRequired
      ? (last?.rawOutput ?? null) || null
      : result.rawOutput,
    model: last?.model ?? null,
    latency_ms: last?.latencyMs ?? null,
    total_latency_ms: total,
    attempts: result.attempts.length,
    error: result.manualInputRequired ? (last?.error ?? null) : null,
    schema_valid: !result.manualInputRequired,
    real_model_call: mode === 'LIVE',
  });
}

export async function runEvaluation(options: {
  dataset: string;
  out: string;
  mode: 'LIVE' | 'GOLD_ECHO';
  caseIds?: string[] | undefined;
}) {
  if (existsSync(options.out))
    throw new Error('결과 폴더가 이미 있습니다. 새 경로를 지정하세요');
  const inputs = readJsonl<{ case_id: string; input: CaseInput }>(
    resolve(options.dataset, 'inputs.jsonl'),
  );
  const meta = new Map(
    readJsonl<{ case_id: string; split: string }>(
      resolve(options.dataset, 'meta.jsonl'),
    ).map((row) => [row.case_id, row.split]),
  );
  const planned = options.caseIds?.length
    ? inputs.filter((row) => options.caseIds!.includes(row.case_id))
    : inputs;
  if (!planned.length) throw new Error('평가할 사례가 없습니다');
  const context = policyContext(
    JSON.parse(readFileSync(POLICY, 'utf8')) as PolicyFile,
  );
  const maxCalls = planned.length * 2;
  const { echo, service } = evaluator(options.mode, options.dataset, maxCalls);
  mkdirSync(options.out, { recursive: true });
  const manifest: Record<string, unknown> = {
    suite: 'be-intake-final-v1',
    runner:
      'backend AiIntakeService.parseOrderRequest (운영 BE 해석 경로, HTTP·DB 제외)',
    mode: options.mode,
    realModelCall: options.mode === 'LIVE',
    promptVersion: PROMPT_VERSION,
    policyVersion: context.version,
    datasetDir: options.dataset.replace(repo, '.').replaceAll('\\', '/'),
    datasetSha256: Object.fromEntries(
      ['inputs.jsonl', 'gold.jsonl', 'meta.jsonl'].map((name) => [
        name,
        sha256(resolve(options.dataset, name)),
      ]),
    ),
    caseIds: planned.map((row) => row.case_id),
    expectedCases: planned.length,
    maxModelCalls: options.mode === 'LIVE' ? maxCalls : 0,
    startedAt: new Date().toISOString(),
    status: 'RUNNING',
    stopReason: null,
  };
  const save = () =>
    writeFileSync(
      resolve(options.out, 'manifest.json'),
      JSON.stringify(manifest, null, 2) + '\n',
    );
  save();
  const responses: string[] = [];
  const attempts: string[] = [];
  try {
    for (const row of planned) {
      const started = performance.now();
      // 정답 출력은 BE 근거 검증(원문 인용)을 통과할 수 없으므로 서비스를 거치지 않고 채점 경로만 확인한다
      const result = echo
        ? echo.result(row.case_id)
        : await service!.parseOrderRequest(intakeInput(row.input, context));
      const total = Math.round(performance.now() - started);
      const split = meta.get(row.case_id);
      attempts.push(...attemptLines(row.case_id, split, result));
      responses.push(
        responseLine(row.case_id, split, result, total, options.mode),
      );
      writeFileSync(
        resolve(options.out, 'responses.jsonl'),
        responses.join('\n') + '\n',
      );
      writeFileSync(
        resolve(options.out, 'attempts.jsonl'),
        attempts.join('\n') + '\n',
      );
    }
    manifest.status = 'COMPLETED';
  } catch {
    manifest.status = 'INTERRUPTED';
    manifest.stopReason = 'RUNNER_ERROR';
  } finally {
    manifest.finishedAt = new Date().toISOString();
    manifest.executedCases = responses.length;
    save();
  }
  return manifest;
}

function arg(name: string) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}
if (require.main === module) {
  const live = process.argv.includes('--live');
  const goldEchoMode = process.argv.includes('--gold-echo');
  const out = arg('--out');
  if (live === goldEchoMode || !out) {
    console.error(
      '사용법: --live 또는 --gold-echo 중 하나와 --out <새 폴더>가 필요합니다',
    );
    process.exit(1);
  }
  runEvaluation({
    dataset: resolve(arg('--dataset') ?? DEFAULT_DATASET),
    out: resolve(out),
    mode: live ? 'LIVE' : 'GOLD_ECHO',
    caseIds: arg('--cases')?.split(',').filter(Boolean),
  }).then(
    (manifest) =>
      console.log(
        JSON.stringify({
          mode: manifest.mode,
          status: manifest.status,
          planned: manifest.expectedCases,
          executed: manifest.executedCases,
        }),
      ),
    () => {
      console.error('평가 실행 실패');
      process.exitCode = 1;
    },
  );
}
