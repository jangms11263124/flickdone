const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createRequire } = require('node:module');

const backend = createRequire(path.resolve('backend/package.json'));
const eslint = createRequire(backend.resolve('eslint'));
const yaml = createRequire(eslint.resolve('@eslint/eslintrc'))('js-yaml');
const minimatch = eslint('minimatch');
const ci = yaml.load(fs.readFileSync('.gitlab-ci.yml', 'utf8'));
const jobs = ['backend-build', 'frontend-build', 'backend-migration-build'];
const mrCondition = '$CI_PIPELINE_SOURCE == "merge_request_event"';
assert.equal(ci['dev-deploy'].rules[0].when, 'manual');
assert.equal(ci['dev-deploy'].rules[0].allow_failure, true);
assert.equal(ci['qa-deploy'].rules[0].when, undefined);
assert.equal(ci.workflow.rules[0].if, mrCondition);
assert.equal(ci.workflow.rules.length, 3);
assert.ok(
  ci.workflow.rules
    .slice(1)
    .every((rule) => rule.if.includes('$CI_COMMIT_REF_PROTECTED == "true"')),
);
assert.equal(ci['runner-check'].rules[0].when, 'on_success');
for (const name of jobs) {
  assert.equal(ci[name].allow_failure, false);
  assert.ok(
    ci[name].rules.some((rule) =>
      rule.if.includes('$CI_COMMIT_BRANCH == "develop"'),
    ),
  );
  assert.ok(
    ci[name].rules.some((rule) => rule.if === mrCondition && rule.changes),
  );
}
for (const [file, expected] of [
  ['frontend/public/icons/google.svg', ['frontend-build']],
  ['backend/src/main.ts', ['backend-build', 'backend-migration-build']],
  ['backend/drizzle/0013_example.sql', ['backend-migration-build']],
  ['pnpm-lock.yaml', jobs],
  ['docs/example.md', []],
]) {
  assert.deepEqual(
    jobs.filter((name) =>
      ci[name].rules
        .find((rule) => rule.if === mrCondition)
        .changes.some((pattern) => minimatch(file, pattern)),
    ),
    expected,
  );
}
for (const name of ['dev-deploy', 'qa-deploy']) {
  assert.ok(
    ci[name].rules.every((rule) =>
      rule.if.includes('$CI_COMMIT_REF_PROTECTED == "true"'),
    ),
  );
  assert.ok(
    ci[name].rules.every((rule) => !rule.if.includes('merge_request_event')),
  );
}

const bash =
  process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
const posix = (value) =>
  process.platform === 'win32'
    ? value
        .replaceAll('\\', '/')
        .replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`)
    : value;
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'd110-ci-test-'));
try {
  const bin = path.join(temporary, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(
    path.join(bin, 'docker'),
    '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> docker.log\nexit "${MOCK_BUILD_EXIT:-0}"\n',
    { mode: 0o700 },
  );
  for (const name of jobs) {
    for (const exitCode of [0, 42]) {
      const work = path.join(temporary, `${name}-${exitCode}`);
      fs.mkdirSync(work);
      const script = path.join(work, 'run.sh');
      fs.writeFileSync(
        script,
        `set -eu\nexport PATH="${posix(bin)}:$PATH"\n${ci[name].script.join('\n')}\n`,
      );
      const result = spawnSync(bash, ['--noprofile', '--norc', posix(script)], {
        cwd: work,
        encoding: 'utf8',
        timeout: 15000,
        env: {
          ...process.env,
          CI_PIPELINE_SOURCE: 'merge_request_event',
          CI_COMMIT_TAG: '',
          CI_COMMIT_SHORT_SHA: 'aabbccdd',
          MOCK_BUILD_EXIT: String(exitCode),
        },
      });
      assert.equal(
        result.status,
        exitCode,
        result.stderr || result.error?.message,
      );
      const log = fs
        .readFileSync(path.join(work, 'docker.log'), 'utf8')
        .trim()
        .split('\n');
      assert.equal(log.length, 1);
      assert.ok(log[0].startsWith('build '));
      assert.ok(!fs.readdirSync(work).some((file) => file.endsWith('.tar.gz')));
    }
  }
  console.log(
    'PASS: MR path selection, protected deployment rules, six mock MR builds; failures stop and archives are skipped',
  );
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
