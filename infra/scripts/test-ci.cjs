const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { gunzipSync } = require('node:zlib');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');

const checks = createRequire(path.resolve('packages/ci-checks/package.json'));
const yaml = checks('js-yaml');
const minimatch = checks('minimatch');
const ci = yaml.load(fs.readFileSync('.gitlab-ci.yml', 'utf8'));
const devDeployment = yaml.load(fs.readFileSync('infra/ci/dev-deploy.yml', 'utf8'));
const jobs = [
  'backend-build',
  'frontend-build',
  'backend-migration-build',
  'cpu-worker-build',
];
const mrCondition = '$CI_PIPELINE_SOURCE == "merge_request_event"';
const mrBuildCondition = `${mrCondition} && $MR_IMAGE_BUILDS_ENABLED != "false"`;
assert.equal(ci.variables.MR_IMAGE_BUILDS_ENABLED, 'true');
const worker = ci['cpu-worker-build'];
assert.equal(worker.allow_failure, false);
assert.ok(worker.script[0].includes('--output=type=cacheonly'));
assert.equal(worker.rules[0].if, mrBuildCondition);
for (const file of [
  'backend/worker/analysis_worker/service.py',
  'backend/worker/nl3d_worker/service.py',
  'AI/nl3d_cpu/requirements.txt',
]) {
  assert.ok(
    worker.rules[0].changes.some((pattern) => minimatch(file, pattern)),
  );
}
assert.ok(
  !worker.rules[0].changes.some((pattern) =>
    minimatch('frontend/src/app/page.tsx', pattern),
  ),
);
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
const maintenance = 'python3 infra/scripts/maintain-runner-storage.py';
const runnerMetrics = ci['runner-metrics-setup'];
assert.equal(runnerMetrics.rules.length, 1);
assert.equal(runnerMetrics.rules[0].when, 'manual');
assert.equal(runnerMetrics.rules[0].allow_failure, true);
assert.ok(runnerMetrics.rules[0].if.includes('$CI_COMMIT_BRANCH == "develop"'));
assert.ok(runnerMetrics.rules[0].if.includes('$CI_COMMIT_REF_PROTECTED == "true"'));
assert.ok(runnerMetrics.rules[0].if.includes('$CI_PIPELINE_SOURCE != "merge_request_event"'));
assert.equal(runnerMetrics.resource_group, 'runner-metrics');
assert.deepEqual(runnerMetrics.script, ['bash infra/scripts/setup-runner-metrics.sh']);
const runnerCollector = yaml.load(fs.readFileSync('infra/logging/runner-metrics.compose.yml', 'utf8'));
assert.equal(runnerCollector.services.metrics.user, '473:473');
assert.equal(runnerCollector.services.metrics.hostname, 'runner');
assert.equal(runnerCollector.services.metrics.privileged, undefined);
assert.equal(runnerCollector.services.metrics.ports, undefined);
assert.deepEqual(runnerCollector.services.metrics.cap_drop, ['ALL']);
assert.equal(runnerCollector.services.prepare.network_mode, 'none');
assert.deepEqual(runnerCollector.services.prepare.cap_add, ['CHOWN']);
assert.ok(runnerCollector.services.prepare.volumes.includes('metrics-data:/data'));
assert.ok(runnerCollector.services.prepare.volumes.every((v) => !v.startsWith('/')));
assert.ok(ci['infra-check'].rules[0].changes.includes('infra/logging/runner-metrics.*'));
assert.ok(ci['infra-check'].script.includes('bash infra/scripts/test-runner-metrics-integration.sh'));
assert.ok(fs.readFileSync('infra/logging/runner-metrics.config', 'utf8').includes('username = "runner-metrics"'));
assert.ok(fs.readFileSync('infra/logging/Caddyfile', 'utf8').includes('path /runner-metrics/api/v1/write'));
assert.ok(fs.readFileSync('infra/logging/compose.yml', 'utf8').includes('./secrets/runner-metrics-auth.caddy:'));
assert.ok(ci['runner-check'].script.includes(`${maintenance} --prune-archives`));
assert.ok(
  !ci['runner-check'].script.some((command) =>
    command.includes('--require-free'),
  ),
);
assert.ok(
  ci['.mr-image-cleanup'].before_script.includes(
    `${maintenance} --require-free`,
  ),
);
// 빌드가 남긴 캐시는 작업 끝(이미지 삭제 뒤)에 정리한다. 공간이 모자라도 작업을 실패시키지 않는 --reclaim
assert.equal(
  ci['.mr-image-cleanup'].after_script.at(-1),
  `${maintenance} --reclaim`,
);
for (const file of ['build-release.sh', 'deploy-worker-from-runner.sh']) {
  const script = fs.readFileSync(`infra/scripts/${file}`, 'utf8');
  assert.ok(script.includes(`${maintenance} --require-free`));
  assert.ok(
    script.indexOf(`${maintenance} --require-free`) <
      script.indexOf('docker build '),
  );
}
const infra = ci['infra-check'];
assert.equal(infra.stage, 'check');
assert.equal(infra.allow_failure, false);
assert.equal(infra.rules[0].if, mrCondition);
assert.equal(infra.rules[1].if, '$CI_COMMIT_REF_PROTECTED == "true"');
for (const file of [
  '.gitlab-ci.yml',
  'infra/scripts/deploy-release.sh',
  'infra/ci/dev-deploy.yml',
  'infra/scripts/test-create-rollout.py',
  'infra/compose.worker.yml',
  'backend/Dockerfile',
  'frontend/Dockerfile',
  'packages/ci-checks/package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'package.json',
]) {
  assert.ok(infra.rules[0].changes.some((pattern) => minimatch(file, pattern)));
}
assert.ok(
  infra.script.some((command) =>
    command.includes('bash /source/infra/scripts/check-ci.sh'),
  ),
);
for (const name of jobs) {
  assert.equal(ci[name].extends, '.mr-image-cleanup');
  assert.equal(ci[name].allow_failure, false);
  assert.equal(ci[name].rules.length, 1);
  assert.ok(
    ci[name].rules.some((rule) => rule.if === mrBuildCondition && rule.changes),
  );
}
for (const [file, expected] of [
  ['frontend/public/icons/google.svg', ['frontend-build']],
  ['backend/src/main.ts', ['backend-build', 'backend-migration-build']],
  ['backend/drizzle/0013_example.sql', ['backend-migration-build']],
  ['backend/tools/migration-plan.cjs', ['backend-migration-build']],
  ['backend/tools/migration-plan.test.cjs', ['backend-migration-build']],
  ['pnpm-lock.yaml', jobs.filter((name) => name !== 'cpu-worker-build')],
  ['docs/example.md', []],
]) {
  assert.deepEqual(
    jobs.filter((name) =>
      ci[name].rules
        .find((rule) => rule.if === mrBuildCondition)
        .changes.some((pattern) => minimatch(file, pattern)),
    ),
    expected,
  );
}
// Unplayed optional manual jobs skip their needs dependants (GitLab >=13.12).
assert.equal(ci['dev-deploy'].environment, undefined);
assert.equal(ci['dev-deploy'].script.length, 1);
assert.ok(ci['dev-deploy'].script[0].startsWith('echo '));
assert.deepEqual(ci['dev-rollout'].needs, ['dev-deploy']);
assert.equal(ci['dev-rollout'].allow_failure, false);
assert.equal(ci['dev-rollout'].resource_group, undefined);
assert.equal(devDeployment.rollout.resource_group, undefined);
assert.equal(ci['dev-rollout'].trigger.strategy, 'mirror');
assert.equal(ci['dev-rollout'].variables.RELEASE_PIPELINE_ID, '$CI_PIPELINE_ID');
assert.deepEqual(ci['dev-rollout'].trigger.include, [{ local: 'infra/ci/dev-deploy.yml' }]);
assert.ok(devDeployment.workflow.rules[0].if.includes('$CI_PIPELINE_SOURCE == "parent_pipeline"'));
assert.ok(devDeployment.workflow.rules[0].if.includes('$CI_COMMIT_REF_PROTECTED == "true"'));
assert.equal(devDeployment['prepare-deployment'].allow_failure, false);
for (const name of ['dev-deploy', 'qa-deploy']) {
  assert.ok(ci[name].rules.every((rule) =>
    rule.if.includes('$CI_COMMIT_REF_PROTECTED == "true"') &&
    !rule.if.includes('merge_request_event')));
}
for (const [environment, prepare, child, name] of [
  ['dev', devDeployment['prepare-deployment'], devDeployment.rollout, 'prepare-deployment'],
  ['qa', ci['qa-deploy'], ci['qa-rollout'], 'qa-deploy'],
]) {
  assert.deepEqual(prepare.artifacts.paths, [
    'deployment-child.yml', 'deployment-plan.json', 'migration-review.md',
  ]);
  assert.equal(prepare.environment.name, environment);
  assert.equal(prepare.environment.action, 'prepare');
  assert.notEqual(prepare.allow_failure, true);
  assert.deepEqual(child.needs, [name]);
  assert.notEqual(child.allow_failure, true);
  assert.equal(child.trigger.include[0].job, name);
  assert.equal(child.trigger.strategy, 'mirror');
  assert.equal(prepare.script[0], `bash infra/scripts/check-deploy-from-runner.sh ${environment}`);
  assert.equal(prepare.script[1], environment === 'dev'
    ? 'bash infra/scripts/build-release.sh "$RELEASE_PIPELINE_ID"'
    : 'bash infra/scripts/build-release.sh');
  assert.equal(prepare.script[2], environment === 'dev'
    ? 'bash infra/scripts/deploy-from-runner.sh dev prepare "$RELEASE_PIPELINE_ID"'
    : 'bash infra/scripts/deploy-from-runner.sh qa');
  assert.deepEqual(prepare.after_script, [`${maintenance} --reclaim`]);
}
for (const dockerfile of ['backend/Dockerfile', 'frontend/Dockerfile']) {
  const contents = fs.readFileSync(dockerfile, 'utf8');
  assert.ok(contents.includes('ARG PNPM_CACHE_SCOPE=local'));
  assert.ok(
    contents.includes('id=d110-pnpm-${PNPM_CACHE_SCOPE},target=/pnpm/store'),
  );
  assert.ok(contents.includes('--store-dir /pnpm/store'));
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
    '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> docker.log\nif [[ $1 == save ]]; then printf "%s" "$2"; exit "${MOCK_SAVE_EXIT:-0}"; fi\nif [[ $1 == build ]]; then exit "${MOCK_BUILD_EXIT:-0}"; fi\nif [[ $1 == run ]]; then exit "${MOCK_RUN_EXIT:-0}"; fi\nif [[ $1 == image && $2 == inspect && ${MOCK_BUILD_EXIT:-0} != 0 ]]; then exit 1; fi\nexit 0\n',
    { mode: 0o700 },
  );
  fs.writeFileSync(
    path.join(bin, 'install'),
    '#!/usr/bin/env bash\n[[ $1 == -d ]] || exit 2\nshift 3\nmkdir -p "$@"\n',
    { mode: 0o700 },
  );
  fs.writeFileSync(
    path.join(bin, 'python3'),
    '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> maintenance.log\nexit "${MOCK_MAINT_EXIT:-0}"\n',
    {
      mode: 0o700,
    },
  );
  fs.writeFileSync(
    path.join(bin, 'gzip'),
    '#!/usr/bin/env bash\nif [[ $1 == -t && ${MOCK_ARCHIVE_EXIT:-0} != 0 ]]; then exit "$MOCK_ARCHIVE_EXIT"; fi\ncommand -p gzip "$@"\n',
    { mode: 0o700 },
  );
  // Execute the real SSH wrapper with fake SSH to catch cleanup/preflight ordering regressions.
  for (const [environment, cleanupExit, preflightExit, expectedCalls] of [
    ['dev', 0, 0, 2], ['dev', 42, 0, 1], ['dev', 0, 43, 2], ['qa', 0, 0, 1],
  ]) {
    const work = path.join(temporary, `target-${environment}-${cleanupExit}-${preflightExit}`);
    const scripts = path.join(work, 'infra/scripts');
    const mockBin = path.join(work, 'bin');
    fs.mkdirSync(scripts, { recursive: true });
    fs.mkdirSync(mockBin);
    for (const file of ['check-deploy-from-runner.sh', 'check-deploy-target.py', 'cleanup-deploy-images.py']) {
      fs.copyFileSync(`infra/scripts/${file}`, path.join(scripts, file));
    }
    for (const file of ['key', 'known-hosts']) fs.writeFileSync(path.join(work, file), 'fixture');
    fs.writeFileSync(path.join(mockBin, 'ssh'),
      '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> ssh.log\nif [[ $* == *aaaaaaaa* ]]; then exit "${MOCK_CLEANUP_EXIT:-0}"; fi\nexit "${MOCK_PREFLIGHT_EXIT:-0}"\n',
      { mode: 0o700 });
    const result = spawnSync(bash, ['--noprofile', '--norc', '-c',
      `export PATH="${posix(mockBin)}:$PATH"; bash infra/scripts/check-deploy-from-runner.sh ${environment}`], {
      cwd: work, encoding: 'utf8', timeout: 15000,
      env: { ...process.env, CI_COMMIT_REF_PROTECTED: 'true', CI_COMMIT_SHORT_SHA: 'aaaaaaaa',
        CI_PIPELINE_ID: '200', RELEASE_PIPELINE_ID: '100', DEPLOY_HOST: 'fixture.invalid',
        DEPLOY_SSH_KEY: posix(path.join(work, 'key')), SSH_KNOWN_HOSTS: posix(path.join(work, 'known-hosts')),
        MOCK_CLEANUP_EXIT: String(cleanupExit), MOCK_PREFLIGHT_EXIT: String(preflightExit) },
    });
    assert.equal(result.status, cleanupExit || preflightExit, result.stderr);
    const log = fs.readFileSync(path.join(work, 'ssh.log'), 'utf8').trim().split('\n');
    assert.equal(log.length, expectedCalls);
    assert.ok(log[0].includes(environment === 'dev' ? "python3 - web 'aaaaaaaa' '100'" : "python3 - web 'qa'"));
    if (environment === 'dev' && expectedCalls === 2) assert.ok(log[1].includes("python3 - web 'dev'"));
  }
  for (const [name, syntax, expected] of [
    ['valid', 'true\n', 0],
    ['invalid', 'if then\n', 2],
  ]) {
    const work = path.join(temporary, `infra-${name}`);
    const scripts = path.join(work, 'infra/scripts');
    fs.mkdirSync(scripts, { recursive: true });
    fs.writeFileSync(path.join(scripts, 'fixture.sh'), syntax);
    fs.writeFileSync(path.join(scripts, 'test-fixture.py'), 'fixture');
    fs.mkdirSync(path.join(work, 'infra/logging'), { recursive: true });
    fs.writeFileSync(path.join(work, 'infra/logging/run-gpu-collector.sh'), 'true\n');
    fs.writeFileSync(
      path.join(scripts, 'test-runner-metrics-integration.sh'),
      '#!/usr/bin/env bash\nexit "${MOCK_RUNNER_METRICS_EXIT:-0}"\n',
    );
    const script = path.join(work, 'run.sh');
    fs.writeFileSync(
      script,
      `set -eu\nexport PATH="${posix(bin)}:$PATH"\n${infra.script.join('\n')}\n`,
    );
    const result = spawnSync(bash, [posix(script)], {
      cwd: work,
      encoding: 'utf8',
      timeout: 15000,
      env: { ...process.env, CI_PROJECT_DIR: work },
    });
    assert.equal(result.status, expected, result.stderr);
    if (expected === 0) {
      fs.writeFileSync(
        path.join(bin, 'python3'),
        '#!/usr/bin/env bash\nexit 42\n',
        { mode: 0o700 },
      );
      const failed = spawnSync(bash, [posix(script)], {
        cwd: work,
        encoding: 'utf8',
        timeout: 15000,
      });
      assert.equal(failed.status, 42, failed.stderr);
      fs.writeFileSync(
        path.join(bin, 'python3'),
        '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> maintenance.log\nexit "${MOCK_MAINT_EXIT:-0}"\n',
        { mode: 0o700 },
      );
      const failedRunnerMetrics = spawnSync(bash, [posix(script)], {
        cwd: work,
        encoding: 'utf8',
        timeout: 15000,
        env: { ...process.env, MOCK_RUNNER_METRICS_EXIT: '43' },
      });
      assert.equal(failedRunnerMetrics.status, 43, failedRunnerMetrics.stderr);
      const failedContainer = spawnSync(bash, [posix(script)], {
        cwd: work,
        encoding: 'utf8',
        timeout: 15000,
        env: { ...process.env, CI_PROJECT_DIR: work, MOCK_RUN_EXIT: '43' },
      });
      assert.equal(failedContainer.status, 43, failedContainer.stderr);
    }
  }
  // Execute the configured preparation commands with isolated stubs, never SSH or Docker.
  for (const [environment, prepare] of [
    ['dev', devDeployment['prepare-deployment']], ['qa', ci['qa-deploy']],
  ]) {
    for (const failAt of [-1, 0, 1, 2]) {
      const work = path.join(temporary, `prepare-${environment}-${failAt}`);
      fs.mkdirSync(path.join(work, 'infra/scripts'), { recursive: true });
      for (const [index, command] of prepare.script.entries()) {
        const file = command.split(' ')[1];
        fs.writeFileSync(path.join(work, file),
          `printf '%s\\n' '${index}' >> steps.log\nprintf '%s\\n' "$*" >> arguments.log\nexit ${index === failAt ? 42 : 0}\n`);
      }
      const script = path.join(work, 'run.sh');
      fs.writeFileSync(script, `set -eu\n${prepare.script.join('\n')}\n`);
      const result = spawnSync(bash, ['--noprofile', '--norc', posix(script)], {
        cwd: work, encoding: 'utf8', timeout: 15000,
        env: { ...process.env, CI_PIPELINE_ID: '200', RELEASE_PIPELINE_ID: '100' },
      });
      assert.equal(result.status, failAt < 0 ? 0 : 42, result.stderr);
      assert.equal(fs.readFileSync(path.join(work, 'steps.log'), 'utf8').trim().split('\n').length,
        failAt < 0 ? 3 : failAt + 1);
      if (failAt < 0 && environment === 'dev') {
        assert.equal(fs.readFileSync(path.join(work, 'arguments.log'), 'utf8'), 'dev\n100\ndev prepare 100\n');
      }
    }
  }
  for (const name of jobs) {
    for (const exitCode of [0, 42]) {
      const work = path.join(temporary, `${name}-${exitCode}`);
      fs.mkdirSync(work);
      const script = path.join(work, 'run.sh');
      fs.writeFileSync(
        script,
        `set -eu\nexport PATH="${posix(bin)}:$PATH"\n${ci['.mr-image-cleanup'].before_script.join('\n')}\n${ci[name].script.join('\n')}\n`,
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
          CI_JOB_ID: '123',
          CI_JOB_NAME: name,
          CI_PROJECT_DIR: work,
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
      assert.equal(
        log.length,
        name === 'backend-migration-build' && exitCode === 0 ? 2 : 1,
      );
      assert.ok(log[0].startsWith('build '));
      assert.ok(
        log[0].includes(
          name === 'cpu-worker-build'
            ? 'PIP_CACHE_SCOPE=mr'
            : 'PNPM_CACHE_SCOPE=mr',
        ),
      );
      assert.ok(
        log[0].includes(`d110-${name.replace(/-build$/, '')}:mr-aabbccdd-123`),
      );
      const cleanup = path.join(work, 'cleanup.sh');
      fs.writeFileSync(
        cleanup,
        `set -eu\nexport PATH="${posix(bin)}:$PATH"\n${ci['.mr-image-cleanup'].after_script.join('\n')}\n`,
      );
      const cleaned = spawnSync(
        bash,
        ['--noprofile', '--norc', posix(cleanup)],
        {
          cwd: work,
          encoding: 'utf8',
          timeout: 15000,
          env: {
            ...process.env,
            CI_COMMIT_SHORT_SHA: 'aabbccdd',
            CI_JOB_ID: '123',
            CI_JOB_NAME: name,
            MOCK_BUILD_EXIT: String(exitCode),
          },
        },
      );
      assert.equal(cleaned.status, 0, cleaned.stderr);
      const cleanupLog = fs.readFileSync(path.join(work, 'docker.log'), 'utf8');
      assert.equal(cleanupLog.includes('image rm '), exitCode === 0);
      // 빌드가 실패해도 남긴 캐시를 정리한다
      assert.ok(
        fs
          .readFileSync(path.join(work, 'maintenance.log'), 'utf8')
          .trim()
          .split('\n')
          .at(-1)
          .endsWith('--reclaim'),
      );
      assert.ok(!cleanupLog.includes('image rm -f'));
      assert.ok(!fs.readdirSync(work).some((file) => file.endsWith('.tar.gz')));
    }
  }
  for (const [saveExit, runExit, archiveExit, maintenanceExit, releasePipeline] of [
    [0, 0, 0, 0],
    [0, 0, 0, 0, '100'],
    [42, 0, 0, 0],
    [0, 43, 0, 0],
    [0, 0, 44, 0],
    [0, 0, 0, 45],
  ]) {
    const work = path.join(
      temporary,
      `release-${saveExit}-${runExit}-${archiveExit}-${maintenanceExit}-${releasePipeline || 'default'}`,
    );
    fs.mkdirSync(work);
    const storage = path.join(work, 'images');
    const script = path.join(work, 'run.sh');
    const contents = fs
      .readFileSync('infra/scripts/build-release.sh', 'utf8')
      .replace('$HOME/d110-images', posix(storage));
    fs.writeFileSync(script, `export PATH="${posix(bin)}:$PATH"\n${contents}`);
    const result = spawnSync(bash, ['--noprofile', '--norc', posix(script),
      ...(releasePipeline ? [releasePipeline] : [])], {
      cwd: work,
      encoding: 'utf8',
      timeout: 15000,
      env: {
        ...process.env,
        CI_COMMIT_REF_PROTECTED: 'true',
        CI_COMMIT_BRANCH: 'develop',
        CI_COMMIT_TAG: '',
        CI_COMMIT_SHA: 'a'.repeat(40),
        CI_COMMIT_SHORT_SHA: 'aaaaaaaa',
        CI_PIPELINE_ID: releasePipeline ? '200' : '100',
        MOCK_BUILD_EXIT: '0',
        MOCK_SAVE_EXIT: String(saveExit),
        MOCK_RUN_EXIT: String(runExit),
        MOCK_ARCHIVE_EXIT: String(archiveExit),
        MOCK_MAINT_EXIT: String(maintenanceExit),
      },
    });
    assert.equal(
      result.status,
      maintenanceExit || runExit || saveExit || archiveExit,
      result.stderr || result.error?.message,
    );
    if (releasePipeline) {
      for (const invalid of ['', '../200']) {
        const rejected = spawnSync(bash, ['--noprofile', '--norc', posix(script), invalid], {
          cwd: work, encoding: 'utf8', timeout: 15000,
          env: { ...process.env, CI_PIPELINE_ID: '200' },
        });
        assert.equal(rejected.status, 2, rejected.stderr);
      }
    }
    const directory = path.join(storage, 'a'.repeat(40), '100');
    assert.ok(!fs.existsSync(path.join(storage, 'a'.repeat(40), '200')));
    if (maintenanceExit) {
      assert.ok(!fs.existsSync(path.join(work, 'docker.log')));
      continue;
    }
    const log = fs
      .readFileSync(path.join(work, 'docker.log'), 'utf8')
      .trim()
      .split('\n');
    const removed = log.filter((line) => line.startsWith('image rm '));
    let expectedImages = ['backend', 'backend-migration', 'frontend'];
    if (runExit) {
      expectedImages = ['backend'];
    } else if (saveExit || archiveExit) {
      expectedImages = [];
    }
    assert.deepEqual(
      removed,
      expectedImages.map((image) => `image rm d110-${image}:aaaaaaaa`),
    );
    for (const removedImage of removed) {
      const reference = removedImage.slice('image rm '.length);
      assert.ok(log.indexOf(`save ${reference}`) < log.indexOf(removedImage));
    }
    if (saveExit || runExit || archiveExit) {
      const failedImage = runExit ? 'backend-migration' : 'backend';
      assert.ok(
        !fs.existsSync(
          path.join(directory, `${failedImage}-image.tar.gz.sha256`),
        ),
      );
      assert.ok(
        !fs.existsSync(path.join(directory, `${failedImage}-image.txt`)),
      );
      continue;
    }
    assert.equal(fs.readdirSync(directory).length, 9);
    for (const image of ['backend', 'backend-migration', 'frontend']) {
      const archive = fs.readFileSync(
        path.join(directory, `${image}-image.tar.gz`),
      );
      assert.equal(gunzipSync(archive).toString(), `d110-${image}:aaaaaaaa`);
      assert.equal(
        fs.readFileSync(path.join(directory, `${image}-image.txt`), 'utf8'),
        `d110-${image}:aaaaaaaa\n`,
      );
      assert.ok(
        fs
          .readFileSync(
            path.join(directory, `${image}-image.tar.gz.sha256`),
            'utf8',
          )
          .startsWith(createHash('sha256').update(archive).digest('hex')),
      );
    }
    const builds = fs
      .readFileSync(path.join(work, 'docker.log'), 'utf8')
      .split('\n')
      .filter((line) => line.startsWith('build '));
    assert.equal(builds.length, 3);
    assert.ok(
      builds.every((line) => line.includes('PNPM_CACHE_SCOPE=protected')),
    );
    assert.ok(builds[1].includes('--target migration'));
  }
  console.log(
    'PASS: optional Dev request, required mirror chain, preparation environment; eight preparation and eight MR mock builds; release archive failure handling',
  );
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
