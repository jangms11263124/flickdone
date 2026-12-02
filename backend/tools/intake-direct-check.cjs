const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { sourceRevision } = require('./source-revision.cjs');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');

if (!process.argv.includes('--live')) {
  console.error('실제 Qwen 호출은 --live 명시가 필요합니다');
  process.exit(1);
}
const backend = path.resolve(__dirname, '..');
const repo = path.resolve(backend, '..');
process.env.TS_NODE_PROJECT = path.join(backend, 'tsconfig.json');
require(path.join(backend, 'node_modules/ts-node/register'));
require(path.join(backend, 'node_modules/reflect-metadata'));
const { JwtService } = require(path.join(backend, 'node_modules/@nestjs/jwt'));
const { AuthKeys } = require(path.join(backend, 'dist/auth/auth-crypto.js'));
const { createLocalTestDatabase } = require(
  path.join(backend, 'test/support/local-test-database.ts'),
);
const { importPolicy } = require(
  path.join(backend, 'src/db/seed/import-policy.ts'),
);
const { policyFileSchema } = require(
  path.join(backend, 'src/db/seed/policy-file.ts'),
);
const schema = require(path.join(backend, 'src/db/schema'));
const reportDir = path.resolve(
  repo,
  process.env.AI_INTAKE_REPORT_DIR || 'docs/ai/test-runs/direct-check',
);
const report = {
  suite: 'compiled-server-direct-http-v1',
  runAt: new Date().toISOString(),
  sourceRevision: sourceRevision(),
  transport:
    'Node fetch → separate compiled NestJS process → actual Qwen → isolated PostgreSQL',
  frontendTested: false,
  fileUploadOrGeometryTested: false,
  planned: 4,
  executed: 0,
  passed: 0,
  failed: 0,
  unexecuted: 4,
  completion: 'INTERRUPTED',
  maxModelCallsIncludingRetries: 8,
  modelEnabledAttemptLogs: 0,
  cases: [],
  cleanup: { serversStopped: false, temporaryDatabaseRemoved: false },
};
let context;
let child;
let base;
let token;
let ownerId;
let jwt;
let activeSteps;
let modelMode = true;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
async function stopServer() {
  if (child?.exitCode !== null) {
    child = undefined;
    return;
  }
  const stopped = new Promise((resolve) => child.once('exit', resolve));
  child.kill();
  await Promise.race([stopped, wait(5000)]);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL');
    await Promise.race([stopped, wait(2000)]);
  }
  if (child.exitCode === null && child.signalCode === null)
    throw new Error('SERVER_STOP_FAILED');
  child = undefined;
}
async function startServer(enabled) {
  const port = await freePort();
  const url = context.pool.options.connectionString;
  const target = new URL(url);
  assert(['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname));
  assert(target.pathname.startsWith('/order_review_test_'));
  base = `http://127.0.0.1:${port}`;
  modelMode = enabled;
  const bootstrap = `
    require('reflect-metadata');
    const { NestFactory } = require('@nestjs/core');
    const { AppModule } = require('./dist/app.module');
    const { configureHttp } = require('./dist/common/openapi');
    const { ConfigService } = require('@nestjs/config');
    (async () => {
      const app = await NestFactory.create(AppModule, { logger: false });
      configureHttp(app);
      app.enableShutdownHooks();
      const config = app.get(ConfigService);
      const hops = config.get('TRUST_PROXY_HOPS');
      if (hops > 0) app.set('trust proxy', hops);
      await app.listen(config.get('PORT'), '127.0.0.1');
    })().catch(() => process.exit(1));
  `;
  child = spawn(process.execPath, ['-e', bootstrap], {
    cwd: backend,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'ignore'],
    env: {
      ...process.env,
      DATABASE_URL: url,
      PORT: String(port),
      NODE_ENV: 'test',
      AI_MVP_ENABLE_MODEL: enabled ? '1' : '0',
      AI_MVP_MAX_MODEL_CALLS: '8',
      AI_MODEL_CALL_LIMIT_MODE: 'cumulative',
    },
  });
  for (let attempt = 0; attempt < 60; attempt++) {
    if (child.exitCode !== null) throw new Error('SERVER_START_FAILED');
    try {
      const response = await fetch(base + '/api/v1/health', {
        signal: AbortSignal.timeout(1000),
      });
      if (response.ok) return;
    } catch {
      /* 서버 시작 대기. 접속 정보는 출력하지 않는다. */
    }
    await wait(250);
  }
  throw new Error('SERVER_HEALTH_TIMEOUT');
}
async function api(method, route, body, expected = 200) {
  const started = performance.now();
  const response = await fetch(base + '/api/v1' + route, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(90000),
  });
  const output = await response.json();
  activeSteps.push({
    method,
    route,
    status: response.status,
    elapsedMs: Math.round(performance.now() - started),
    response: output,
  });
  assert.equal(response.status, expected, `HTTP_STATUS_${method}_${route}`);
  return output;
}
async function newQuote(options) {
  const id = randomUUID();
  const publicId = `fil_${id.slice(0, 18)}`;
  await context.db.insert(schema.uploadedFiles).values({
    id,
    publicId,
    ownerId,
    kind: 'MODEL',
    format: 'STL',
    unit: 'MM',
    status: 'UPLOADED',
    uploadKey: `test/${id}`,
    storageKey: `files/${id}`, // 업로드 완료 파일은 원본 키가 있다 (없으면 삭제로 판정, ERD 1.9)
    originalName: 'direct-case.stl',
  });
  return api(
    'POST',
    '/quotes',
    { items: [{ fileId: publicId, ...options }] },
    201,
  );
}
async function databaseOptions(quoteNo) {
  const result = await context.pool.query(
    'SELECT i.material_code, i.quantity, i.finish_codes, i.draft_options FROM quote_items i JOIN quotes q ON q.id = i.quote_id WHERE q.quote_no = $1 AND i.item_no = 1',
    [quoteNo],
  );
  return result.rows[0];
}
async function scenario(id, name, work) {
  activeSteps = [];
  try {
    const observed = await work();
    report.cases.push({
      id,
      name,
      modelEnabled: modelMode,
      pass: true,
      observed,
      steps: activeSteps,
    });
    report.passed++;
    console.log(JSON.stringify({ scenario: id, pass: true }));
  } catch {
    report.cases.push({
      id,
      name,
      modelEnabled: modelMode,
      pass: false,
      error: 'ASSERTION_OR_HTTP_FAILED',
      steps: activeSteps,
    });
    report.failed++;
    console.log(JSON.stringify({ scenario: id, pass: false }));
  }
  report.executed++;
}

(async () => {
  context = await createLocalTestDatabase();
  const policy = policyFileSchema.parse(
    JSON.parse(
      fs.readFileSync(
        path.join(backend, 'test/support/intake-policy.sample.json'),
        'utf8',
      ),
    ),
  );
  await context.db.transaction((tx) => importPolicy(tx, policy));
  ownerId = randomUUID();
  const publicId = `usr_${ownerId.slice(0, 18)}`;
  await context.db.insert(schema.users).values({
    id: ownerId,
    publicId,
    email: `${ownerId}@example.invalid`,
    role: 'CUSTOMER',
    status: 'ACTIVE',
  });
  jwt = new JwtService({ secret: new AuthKeys(process.env.JWT_SECRET).jwt });
  token = await jwt.signAsync({ sub: publicId, tv: 0 }, { expiresIn: '10m' });
  await startServer(true);
  const health = await fetch(base + '/api/v1/health').then((response) =>
    response.json(),
  );
  const openApi = await fetch(base + '/api/docs-json').then((response) =>
    response.json(),
  );
  report.server = {
    health,
    quotePaths: Object.keys(openApi.paths).filter((route) =>
      route.includes('/quotes'),
    ),
  };

  await scenario(
    'normal-confirm-save',
    '해석 제안은 저장하지 않고 고객 확인 후 PostgreSQL에 저장',
    async () => {
      const q = await newQuote();
      const route = `/quotes/${q.quoteNo}`;
      const result = await api('POST', route + '/interpret', {
        text: '회색 재질로 2개, 샌딩해서 제작해 주세요.',
      });
      assert.equal(result.manualInputRequired, false);
      assert.deepEqual(result.items[0].fields, {
        materialCode: 'STD_GREY',
        quantity: 2,
        finishCodes: ['SANDING'],
      });
      const before = await databaseOptions(q.quoteNo);
      assert.equal(before.material_code, null);
      assert.equal(before.quantity, null);
      assert.equal(before.draft_options, null);
      await api('PATCH', route + '/items/1', result.items[0].fields);
      const after = await databaseOptions(q.quoteNo);
      assert.equal(after.material_code, 'STD_GREY');
      assert.equal(after.quantity, 2);
      assert.deepEqual(after.finish_codes, ['SANDING']);
      const saved = await api('GET', route);
      assert.equal(saved.items[0].options.quantity, 2);
      return { before, proposed: result.items[0].fields, after };
    },
  );
  await scenario(
    'conflict-select-save',
    '유효하지 않은 단독 변경은 거부하고 고객 선택 조합은 저장',
    async () => {
      const q = await newQuote({
        materialCode: 'STD_GREY',
        quantity: 2,
        finishCodes: ['PAINTING'],
      });
      const route = `/quotes/${q.quoteNo}`;
      const result = await api('POST', route + '/interpret', {
        text: '재질만 투명 레진으로 변경해 주세요.',
      });
      assert.equal(result.items[0]?.fields.materialCode, undefined);
      const choice = result.conflicts
        .flatMap((conflict) => conflict.choices)
        .find(
          (row) =>
            row.fields.materialCode === 'CLEAR' &&
            row.fields.finishCodes?.length === 0,
        );
      assert(choice);
      await api('PATCH', route + '/items/1', { materialCode: 'CLEAR' }, 400);
      const held = await databaseOptions(q.quoteNo);
      assert.equal(held.material_code, 'STD_GREY');
      assert.deepEqual(held.finish_codes, ['PAINTING']);
      await api('PATCH', route + '/items/1', choice.fields);
      const after = await databaseOptions(q.quoteNo);
      assert.equal(after.material_code, 'CLEAR');
      assert.deepEqual(after.finish_codes, []);
      return { held, choice, after };
    },
  );
  await scenario(
    'manual-change-protected',
    '고객의 회색 7개 샌딩을 과거 투명 2개로 되돌리지 않음',
    async () => {
      const q = await newQuote();
      const route = `/quotes/${q.quoteNo}`;
      await api('POST', route + '/interpret', { text: '투명 레진 2개' });
      await api('PATCH', route + '/items/1', {
        materialCode: 'STD_GREY',
        quantity: 7,
        finishCodes: ['SANDING'],
      });
      const before = await databaseOptions(q.quoteNo);
      const result = await api('POST', route + '/interpret', {
        text: '직접 수정한 옵션 그대로 진행해 주세요.',
      });
      assert.equal(result.manualInputRequired, false);
      const saved = await api('GET', route);
      const options = saved.items[0].options;
      assert.deepEqual({ ...options, ...result.items[0]?.fields }, options);
      assert.equal(options.materialCode, 'STD_GREY');
      assert.equal(options.quantity, 7);
      assert.deepEqual(options.finishCodes, ['SANDING']);
      const after = await databaseOptions(q.quoteNo);
      assert.deepEqual(before, after);
      return { before, returnedFields: result.items[0]?.fields, after };
    },
  );
  const enabledLogs = await context.pool.query(
    "SELECT round, attempt_no, schema_valid, error, latency_ms, model <> 'unavailable' AS received_model_response FROM ai_call_logs WHERE kind = 'INTERPRET' ORDER BY created_at, attempt_no",
  );
  report.modelEnabledAttemptLogs = enabledLogs.rows.length;
  report.enabledModelLogs = enabledLogs.rows;
  await stopServer();
  await startServer(false);
  await scenario(
    'model-disabled-recovery',
    '모델 호출 차단 설정의 장애 주입과 직접 입력 복구',
    async () => {
      const q = await newQuote();
      const route = `/quotes/${q.quoteNo}`;
      const first = await api('POST', route + '/interpret', {
        text: '회색 재질 2개',
      });
      assert.equal(first.manualInputRequired, true);
      assert.equal(first.needsReview, false);
      const second = await api('POST', route + '/interpret', {
        text: '다시 확인해 주세요.',
      });
      assert.equal(second.manualInputRequired, true);
      assert.equal(second.needsReview, true);
      await api('PATCH', route + '/items/1', {
        materialCode: 'STD_GREY',
        quantity: 2,
        finishCodes: [],
      });
      const after = await databaseOptions(q.quoteNo);
      assert.equal(after.quantity, 2);
      const logs = await context.pool.query(
        'SELECT round, attempt_no, schema_valid FROM ai_call_logs l JOIN quotes q ON q.id=l.quote_id WHERE q.quote_no=$1 ORDER BY round, attempt_no',
        [q.quoteNo],
      );
      assert.equal(logs.rows.length, 4);
      assert(logs.rows.every((row) => row.schema_valid === false));
      return {
        manualInputRequired: second.manualInputRequired,
        needsReview: second.needsReview,
        after,
        failedAttemptLogs: logs.rows,
        note: '고의적인 MODEL_DISABLED 설정 시험이며 실제 외부 서버 장애가 아님',
      };
    },
  );
})()
  .catch(() => {
    report.error = 'DIRECT_RUN_FAILED';
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      await stopServer();
      report.cleanup.serversStopped = true;
    } catch {
      report.cleanup.serversStopped = false;
    }
    try {
      await context?.dispose();
      report.cleanup.temporaryDatabaseRemoved = Boolean(context);
    } catch {
      report.cleanup.temporaryDatabaseRemoved = false;
    }
    report.unexecuted = report.planned - report.executed;
    report.completion = report.unexecuted === 0 ? 'COMPLETE' : 'INTERRUPTED';
    report.finalPassRate =
      report.unexecuted === 0 ? report.passed / report.planned : null;
    fs.mkdirSync(reportDir, { recursive: true });
    fs.writeFileSync(
      path.join(reportDir, 'direct-http-results.json'),
      JSON.stringify(report, null, 2) + '\n',
    );
    if (
      report.passed !== report.planned ||
      !report.cleanup.serversStopped ||
      !report.cleanup.temporaryDatabaseRemoved
    )
      process.exitCode = 1;
  });
