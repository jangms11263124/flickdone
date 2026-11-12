/* Opt-in standalone AI harness. No quote routes, database, or policy mutation. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Decimal = require('decimal.js');
const { DfmExplanationService } = require('../src/ai/dfm-explanation.service');
const {
  explanationFactsFromChecks,
  EXPLANATION_VERSION,
} = require('../src/ai/dfm-explanation.types');
const {
  allowedAdvice,
  reasonCode,
} = require('../src/ai/dfm-explanation.catalog');
const {
  QwenDfmExplanationProvider,
} = require('../src/ai/qwen-dfm-explanation.provider');
const {
  checkMinWall,
  checkMinFeature,
  checkOverhang,
  checkCavity,
  checkResult,
  checkVerifiedFeatureAbsence,
} = require('../src/dfm/dfm-rules');

function configFromEnvironment() {
  const config = {
    enabled: process.env.AI_MVP_ENABLE_MODEL === '1',
    model: process.env.QWEN_MODEL || 'qwen3.8-27b',
    maxCalls: Math.min(7, Number(process.env.AI_MVP_MAX_MODEL_CALLS || 80)),
    timeoutMs: Math.min(
      25000,
      Number(process.env.AI_MVP_MODEL_TIMEOUT_MS || 25000),
    ),
  };
  if (process.env.QWEN_BASE_URL) config.baseUrl = process.env.QWEN_BASE_URL;
  if (process.env.QWEN_API_KEY) config.apiKey = process.env.QWEN_API_KEY;
  return config;
}

async function main() {
  const args = process.argv.slice(2);
  const outputIndex = args.indexOf('--output');
  if (
    outputIndex < 0 ||
    !args[outputIndex + 1] ||
    args.some(
      (arg, index) =>
        index !== outputIndex + 1 && !['--output', '--live'].includes(arg),
    )
  )
    throw new Error('Use --output <new-file> [--live]');
  const output = path.resolve(args[outputIndex + 1]);
  if (fs.existsSync(output))
    throw new Error('Output must be new; historical evidence is preserved');
  const live = args.includes('--live');
  const configuration = configFromEnvironment();
  if (live && !configuration.enabled) {
    process.stdout.write(
      JSON.stringify({
        mode: 'LIVE_NOT_RUN',
        actualModelCalls: 0,
        reason: 'MODEL_DISABLED',
      }) + '\n',
    );
    process.exitCode = 2;
    return;
  }
  let calls = 0;
  const fixture = {
    complete: async (request) => ({
      rawOutput: JSON.stringify({
        requestId: request.requestId,
        snapshotHash: request.snapshotHash,
        checks: request.checks.map((fact) => ({
          ruleCode: fact.ruleCode,
          verdict: fact.verdict,
          measured: fact.measured,
          threshold: fact.threshold,
          unit: fact.unit,
          reasonCode: reasonCode(fact),
          adviceCodes: [allowedAdvice(fact)[0]],
        })),
      }),
      model: 'fixture-stub',
      latencyMs: 0,
    }),
  };
  const transport = live
    ? new QwenDfmExplanationProvider(configuration)
    : fixture;
  const provider = {
    complete: (request, signal) => {
      calls++;
      return transport.complete(request, signal);
    },
  };
  const service = new DfmExplanationService(
    provider,
    live ? configuration.timeoutMs : 1000,
  );
  const samples = [
    [
      'wall-fail',
      checkMinWall(new Decimal('0.3'), new Decimal('0.4'), new Decimal('0.6')),
    ],
    [
      'wall-warn',
      checkMinWall(new Decimal('0.5'), new Decimal('0.4'), new Decimal('0.6')),
    ],
    ['feature-warn', checkMinFeature(new Decimal('0.2'), new Decimal('0.3'))],
    ['overhang-warn', checkOverhang(new Decimal('0.411'), new Decimal('0.3'))],
    ['cavity-warn', checkCavity(true)],
    [
      'mesh-fail',
      checkResult(
        'MESH_ERROR',
        'FAIL',
        '메시 수리 실패로 파일 보완이 필요합니다.',
      ),
    ],
    [
      'build-warn',
      checkResult('BUILD_VOLUME', 'WARN', '권장 출력 방향을 확인해 주세요.'),
    ],
    ['pass-skipped', checkVerifiedFeatureAbsence(new Decimal('0.3'))],
  ];
  const results = [];
  for (const [name, check] of samples) {
    const input = {
      context: {
        quoteRevisionId: '11111111-1111-4111-8111-111111111111',
        quoteRevisionItemId: '22222222-2222-4222-8222-222222222222',
        meshAnalysisId: '33333333-3333-4333-8333-333333333333',
        materialCode: 'STD_GREY',
        policyVersion: 'synthetic-confirmed-result-v1',
      },
      checks: explanationFactsFromChecks([check]),
    };
    const start = performance.now();
    const job = service.start(input);
    const initialMs = performance.now() - start;
    const result = await job.completion;
    const factsUnchanged = result.checks.every((row, index) => {
      const fact = input.checks[index];
      return ['ruleCode', 'verdict', 'measured', 'threshold', 'unit'].every(
        (key) => row[key] === fact[key],
      );
    });
    results.push({
      case: name,
      factsUnchanged,
      defaultReturnedImmediately:
        job.initial.checks[0].explanation === check.explanation,
      initialMs,
      totalMs: performance.now() - start,
      outcome: result.outcome,
      failureCode: result.failureCode,
      explanation: result.checks[0].explanation,
      explanationSource: result.checks[0].explanationSource,
    });
  }
  const files = fs
    .readdirSync(path.resolve(__dirname, '../src/ai'))
    .filter(
      (name) =>
        name.startsWith('dfm-explanation') ||
        name.startsWith('qwen-dfm-explanation'),
    )
    .map((name) => path.resolve(__dirname, '../src/ai', name));
  files.push(
    path.resolve(__dirname, '../src/ai/assets/dfm-explanation-r2.md'),
    __filename,
  );
  const passed = results.filter(
    (row) =>
      row.factsUnchanged &&
      row.defaultReturnedImmediately &&
      ['AI', 'SKIPPED'].includes(row.outcome),
  ).length;
  const report = {
    suite: '113-dfm-explanation-v1',
    mode: live ? 'LIVE_QWEN' : 'OFFLINE_FIXTURE',
    promptVersion: EXPLANATION_VERSION,
    planned: samples.length,
    executed: results.length,
    passed,
    failed: results.length - passed,
    unexecuted: samples.length - results.length,
    completion: results.length === samples.length ? 'COMPLETE' : 'PARTIAL',
    actualModelCalls: live ? transport.attemptedModelCalls : 0,
    simulatedProviderCalls: live ? 0 : calls,
    databaseIntegrationTested: false,
    quoteApiIntegrationTested: false,
    sourceSha256: Object.fromEntries(
      files.map((file) => [
        path
          .relative(path.resolve(__dirname, '../..'), file)
          .replaceAll('\\', '/'),
        crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
      ]),
    ),
    results,
  };
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', {
    flag: 'wx',
  });
  process.stdout.write(
    JSON.stringify({
      mode: report.mode,
      planned: report.planned,
      executed: report.executed,
      passed,
      actualModelCalls: report.actualModelCalls,
    }) + '\n',
  );
  if (passed !== samples.length) process.exitCode = 1;
}
main().catch(() => {
  process.stderr.write(
    'DFM explanation verification failed; no private error details recorded.\n',
  );
  process.exitCode = 1;
});
