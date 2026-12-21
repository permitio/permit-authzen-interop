import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { parse } from 'yaml';
import { WEBHOOK } from '#ci/slack-testing.ts';

interface Job {
  name: string;
  if?: string;
  'timeout-minutes': number;
  steps: { run?: string }[];
}

interface Workflow {
  on: { pull_request: null; push: { branches: string[] } };
  permissions: { contents: string };
  jobs: Record<string, Job> & {
    ci: Job & { needs: string[] };
    alert: Job;
    check: Job & { strategy: { matrix: { include: { node: string; tooling?: boolean }[] } } };
  };
}

const workflow = parse(readFileSync('.github/workflows/ci.yml', 'utf8')) as Workflow;
const { jobs } = workflow;

test('CI protects every PR and all supported Node versions', () => {
  assert.deepEqual(workflow.on, { pull_request: null, push: { branches: ['main'] } });
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  for (const job of Object.values(jobs)) {
    assert.ok(job['timeout-minutes'] > 0);
  }
  assert.equal(jobs.ci.name, 'CI');
  assert.equal(jobs.ci.if, 'always()');
  const gates = Object.keys(jobs).filter((name) => name !== 'ci' && name !== 'alert');
  assert.deepEqual(jobs.ci.needs.toSorted(), gates.toSorted());
});

test('the test matrix runs the pinned Node and covers every supported major', () => {
  const versions = jobs.check.strategy.matrix.include;
  const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as {
    engines: { node: string };
  };
  const majors = manifest.engines.node.match(/\d+(?=\.\d+\.\d+)/gu);
  assert.deepEqual(
    versions.map((entry) => entry.node.split('.')[0]),
    majors,
  );
  assert.equal(versions.filter((entry) => entry.tooling).length, 1);
  const pinned = readFileSync('.nvmrc', 'utf8').trim();
  assert.ok(versions.some((entry) => entry.node === pinned));
});

test('a cancelled, failed or unexpectedly skipped check blocks CI', () => {
  const gate = jobs.ci.steps[0]?.run;
  assert.ok(gate);
  for (const event of ['pull_request', 'push']) {
    const results = Object.fromEntries(
      jobs.ci.needs.map((name) => [
        name,
        { result: name === 'review' && event === 'push' ? 'skipped' : 'success' },
      ]),
    );
    const run = (overrides: Record<string, { result: string }>): number | null =>
      spawnSync('bash', ['-euo', 'pipefail', '-c', gate], {
        env: { GITHUB_EVENT_NAME: event, RESULTS: JSON.stringify({ ...results, ...overrides }) },
      }).status;
    assert.equal(run({}), 0);
    for (const name of jobs.ci.needs) {
      for (const result of ['failure', 'cancelled', 'skipped']) {
        if (results[name]?.result !== result) {
          assert.equal(run({ [name]: { result } }), 1);
        }
      }
    }
  }
});

function tempDirectory(context: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), 'authzen-ci-'));
  context.after(() => rmSync(folder, { recursive: true }));
  return folder;
}

test('a failed gate on main links the run, and a refused Slack post fails', (context) => {
  const alert = jobs.alert.steps[0]?.run;
  assert.ok(alert);
  const folder = tempDirectory(context);
  writeFileSync(join(folder, 'curl'), '#!/usr/bin/env bash\nset -euo pipefail\ncat\nexit 22\n', {
    mode: 0o700,
  });
  const run = (webhook: string) =>
    spawnSync('bash', ['-euo', 'pipefail', '-c', alert], {
      encoding: 'utf8',
      env: {
        PATH: `${folder}:${process.env['PATH']}`,
        WEBHOOK: webhook,
        GITHUB_SERVER_URL: 'https://github.com',
        GITHUB_REPOSITORY: 'example/gateway',
        GITHUB_RUN_ID: '123',
      },
    });
  const missing = run('');
  assert.equal(missing.status, 0);
  assert.match(missing.stdout, /notice/u);
  assert.equal(run('https://example.invalid').status, 1);
  const refused = run(WEBHOOK);
  assert.equal(refused.status, 22);
  assert.match(refused.stdout, /example\/gateway\/actions\/runs\/123/u);
});

test('an unverified Gitleaks download is rejected before extraction', (context) => {
  const folder = tempDirectory(context);
  writeFileSync(
    join(folder, 'curl'),
    '#!/usr/bin/env bash\nset -euo pipefail\necho invalid > "$RUNNER_TEMP/gitleaks.tar.gz"\n',
    { mode: 0o700 },
  );
  const result = spawnSync('bash', ['.github/scripts/install-gitleaks.sh'], {
    encoding: 'utf8',
    env: { RUNNER_TEMP: folder, PATH: `${folder}:${process.env['PATH']}`, LC_ALL: 'C' },
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Gitleaks checksum mismatch/u);
});

test('Gitleaks rejects empty scans, failed git commands and findings', (context) => {
  const folder = tempDirectory(context);
  const scan = (message: string, code: number) => {
    writeFileSync(
      join(folder, 'gitleaks'),
      `#!/usr/bin/env bash\nset -euo pipefail\necho "${message}"\nexit ${code}\n`,
      { mode: 0o700 },
    );
    return spawnSync('bash', ['.github/scripts/scan-commits.sh'], {
      env: {
        PATH: `${folder}:${process.env['PATH']}`,
        RUNNER_TEMP: folder,
        SCAN_BASE: 'a'.repeat(40),
        SCAN_HEAD: 'b'.repeat(40),
      },
    }).status;
  };
  writeFileSync(
    join(folder, 'git'),
    `#!/usr/bin/env bash
set -euo pipefail
case "$1" in
rev-parse) echo false ;;
rev-list) echo 1 ;;
cat-file) exit 0 ;;
*) exit 2 ;;
esac
`,
    { mode: 0o700 },
  );
  assert.equal(scan('1 commits scanned.', 0), 0);
  assert.equal(scan('0 commits scanned.', 0), 2);
  assert.equal(scan('1 commits scanned. stderr is not empty', 0), 2);
  assert.equal(scan('1 commits scanned.', 10), 1);
  assert.equal(scan('1 commits scanned.', 127), 2);
});
