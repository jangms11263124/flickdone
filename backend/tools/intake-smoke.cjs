const fs = require('node:fs');
const path = require('node:path');
const repo = path.resolve(__dirname, '../..');
if (!process.argv.includes('--live')) {
  console.error('실제 Qwen 호출은 --live 명시가 필요합니다');
  process.exit(1);
}
process.env.TS_NODE_PROJECT = path.join(repo, 'backend/tsconfig.json');
require(path.join(repo, 'backend/node_modules/ts-node/register'));
require(path.join(repo, 'backend/node_modules/reflect-metadata'));
const { ConfigService } = require(
  path.join(repo, 'backend/node_modules/@nestjs/config'),
);
const { validateEnv } = require(path.join(repo, 'backend/src/config/env.ts'));
const { QwenIntakeProvider } = require(
  path.join(repo, 'backend/src/ai/qwen-intake.provider.ts'),
);
const { AiIntakeService } = require(
  path.join(repo, 'backend/src/ai/intake.service.ts'),
);
const { intakeInput } = require(
  path.join(repo, 'backend/test/support/intake.fixture.ts'),
);
const report = {
  implementation: '105 NestJS core',
  maxModelCallsIncludingRetries: 6,
  planned: 3,
  executed: 0,
  passed: 0,
  complete: false,
  cases: [],
};
const provider = new QwenIntakeProvider(
  new ConfigService({
    ...validateEnv(process.env),
    AI_MVP_ENABLE_MODEL: '1',
    AI_MVP_MAX_MODEL_CALLS: 6,
    AI_MODEL_CALL_LIMIT_MODE: 'cumulative',
  }),
);
const service = new AiIntakeService(provider);
(async () => {
  for (const [id, text, expected] of [
    [
      'current-options',
      '직접 수정한 옵션 그대로 진행해 주세요.',
      { materialCode: 'STD_GREY', quantity: 7, finishCodes: ['SANDING'] },
    ],
    ['basic-clear', '투명 레진 2개', { materialCode: 'CLEAR', quantity: 2 }],
    ['basic-grey', '회색 재질 3개', { materialCode: 'STD_GREY', quantity: 3 }],
  ]) {
    const input = intakeInput();
    input.text = text;
    if (id === 'current-options') {
      input.items[0].current = {
        materialCode: 'STD_GREY',
        quantity: 7,
        finishCodes: ['SANDING'],
        layerHeightMm: null,
      };
      input.history = [{ round: 0, questions: [], answer: '투명 레진 2개' }];
    }
    const result = await service.parseOrderRequest(input);
    const fields = result.items[0]?.fields;
    const pass =
      !result.manualInputRequired &&
      Object.entries(expected).every(
        ([key, value]) =>
          JSON.stringify({ ...input.items[0].current, ...fields }[key]) ===
          JSON.stringify(value),
      );
    report.executed++;
    if (pass) report.passed++;
    report.cases.push({
      id,
      text,
      expected,
      fields: fields ?? null,
      pass,
      attempts: result.attempts.map(
        ({ attemptNo, schemaValid, error, latencyMs }) => ({
          attemptNo,
          schemaValid,
          error,
          latencyMs,
        }),
      ),
    });
    console.log(JSON.stringify({ id, pass, attempts: result.attempts.length }));
  }
  report.complete = report.executed === report.planned;
})()
  .catch(() => {
    report.error = 'LIVE_RUN_FAILED';
    process.exitCode = 1;
  })
  .finally(() => {
    fs.writeFileSync(
      path.join(repo, 'docs/ai/105-live-results.json'),
      JSON.stringify(report, null, 2) + '\n',
    );
    if (report.passed !== report.planned) process.exitCode = 1;
  });
