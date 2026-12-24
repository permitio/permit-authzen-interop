import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { parse } from 'yaml';

interface Step {
  id?: string;
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
  'continue-on-error'?: boolean;
}

interface Job {
  needs?: string | string[];
  if?: string;
  permissions?: Record<string, string>;
  outputs?: Record<string, string>;
  steps: Step[];
  'continue-on-error'?: boolean;
}

interface Part {
  type: string;
  job?: string;
  step?: string;
  file?: string;
}

const directory = join(import.meta.dirname, '..', 'workflows');
const files = readdirSync(directory).filter((path) => /\.ya?ml$/u.test(path));

function expression(code: string): string {
  return `\${{ ${code} }}`;
}

function jobs(file: string): Record<string, Job> {
  return (parse(readFileSync(join(directory, file), 'utf8')) as { jobs: Record<string, Job> }).jobs;
}

const ci = {
  file: 'ci.yml',
  id: 'alert',
  message: 'checks',
  webhook: 'PERMITIO_RND_SLACK_WEBHOOK_URL',
  withoutWebhook: 'warn',
  permissions: {},
};
const security = {
  file: 'security.yml',
  id: 'notify',
  message: 'security-scan',
  webhook: 'PERMITIO_SECURITY_ALERTS_SLACK_WEBHOOK_URL',
  withoutWebhook: undefined,
  permissions: { contents: 'read', 'pull-requests': 'read' },
};
const posts = [ci, security];
type Post = (typeof posts)[number];

function jobOf({ file, id }: Post): Job {
  const job = jobs(file)[id];
  assert.ok(job, `${file} has no job ${id}`);
  return job;
}

/** The step that posts, and the last step, which posts when that one did not start. */
function stepsOf(post: Post): { action: Step; fallback: Step } {
  const [action, fallback] = jobOf(post).steps.slice(-2);
  assert.ok(action && fallback, post.file);
  return { action, fallback };
}

function configOf(post: Post): { parts?: Part[] } {
  return JSON.parse(String(stepsOf(post).action.with?.['config'])) as { parts?: Part[] };
}

test('only the posts and their fallbacks read a Slack webhook', () => {
  for (const file of files) {
    const post = posts.find((candidate) => candidate.file === file);
    const reads = JSON.stringify(jobs(file)).match(/\w*SLACK_WEBHOOK_URL/gu) ?? [];
    assert.deepEqual(reads, post ? [post.webhook, post.webhook] : [], file);
  }
});

test('every message goes through the pinned Slack action', () => {
  const users = files.flatMap((file) =>
    Object.entries(jobs(file)).flatMap(([id, { steps }]) =>
      steps
        .filter(({ uses }) => /slack/iu.test(uses ?? ''))
        .map(({ uses }) => ({ job: `${file} ${id}`, uses: uses ?? '' })),
    ),
  );
  assert.deepEqual(
    users.map(({ job }) => job).toSorted(),
    posts.map(({ file, id }) => `${file} ${id}`).toSorted(),
  );
  assert.equal(new Set(users.map(({ uses }) => uses)).size, 1);
  assert.match(users[0]?.uses ?? '', /^permitio\/actions\/slack-notify@[\da-f]{40}$/u);
});

for (const post of posts) {
  const { file } = post;

  test(`the Slack message of ${file} goes to its channel whatever came before`, () => {
    const job = jobOf(post);
    const { action } = stepsOf(post);
    assert.equal(action.id, 'post');
    assert.equal(action.if, expression('always()'));
    assert.equal(action.with?.['webhook-url'], expression(`secrets.${post.webhook}`));
    assert.equal(action.with['message'], post.message);
    assert.equal(action.with['needs'], expression('toJSON(needs)'));
    assert.equal(action.with['if-no-webhook'], post.withoutWebhook);
    assert.equal(action.with['dry-run'], undefined);
    assert.equal(action['continue-on-error'], undefined);
    assert.equal(job['continue-on-error'], undefined);
    assert.deepEqual(job.permissions, post.permissions);
  });

  // The action refuses a job, a step or a placeholder that is not there only when it runs.
  test(`the Slack message of ${file} names only what its job has`, () => {
    const job = jobOf(post);
    const needs = [job.needs ?? []].flat();
    const steps = job.steps.map(({ id }) => id);
    const config = configOf(post);
    for (const part of config.parts ?? []) {
      if (part.job) assert.ok(needs.includes(part.job), part.job);
      if (part.step) assert.ok(steps.includes(part.step), part.step);
    }
    const sources = new Set([
      'env.RUNNER_TEMP',
      'run.repository-url',
      'steps.queue.outputs.open',
      'steps.queue.outputs.oldest_days',
      ...needs.flatMap((id) =>
        Object.keys(jobs(file)[id]?.outputs ?? {}).map((name) => `needs.${id}.outputs.${name}`),
      ),
    ]);
    const placeholders = JSON.stringify(config).matchAll(/\{(?<name>[a-z]+(?:\.[\w-]+)+)\}/gu);
    for (const { groups } of placeholders) {
      assert.ok(sources.has(groups?.['name'] ?? ''), groups?.['name']);
    }
  });

  test(`the Slack message of ${file} is replaced by a text when the action did not start`, () => {
    const { fallback } = stepsOf(post);
    assert.equal(fallback.name, 'Post that the message was not posted');
    assert.equal(fallback.if, expression("always() && steps.post.outputs.outcome == ''"));
    assert.equal(fallback['continue-on-error'], undefined);
    assert.equal(fallback.env?.['WEBHOOK'], expression(`secrets.${post.webhook}`));
    assert.equal(fallback.run, stepsOf(ci).fallback.run);
    assert.doesNotMatch(fallback.run ?? '', /\$\{\{/u);
  });
}

// Records the arguments, the file that --config names and the payload instead of posting.
const fakeCurl = `#!${process.execPath}
const { readFileSync, writeFileSync } = require('node:fs');
const args = process.argv.slice(2);
const config = readFileSync(args[args.indexOf('--config') + 1], 'utf8');
const payload = JSON.parse(readFileSync(0, 'utf8'));
writeFileSync(process.env.CURL_LOG, JSON.stringify({ args, config, payload }));
process.exitCode = Number(process.env.CURL_EXIT);
`;
const webhook = 'https://hooks.slack.com/services/T000/B000/planted';

// Nothing escapes the text, so these are all the values that it can hold.
const values: Record<string, string> = {
  'github.repository': 'example/gateway',
  'github.run_id': '42',
  'github.server_url': 'https://github.com',
  'needs.ci.result': 'cancelled',
};

function resolve(text = ''): string {
  return text.replaceAll(/\$\{\{ (?<code>.+?) \}\}/gu, (_, name: string) => {
    const value = values[name];
    assert.ok(value, `${name} is not a value for this text`);
    return value;
  });
}

function runFallback(context: TestContext, post: Post, exit: number) {
  const bin = mkdtempSync(join(tmpdir(), 'authzen-slack-'));
  context.after(() => rmSync(bin, { recursive: true }));
  writeFileSync(join(bin, 'curl'), fakeCurl, { mode: 0o700 });
  const log = join(bin, 'curl.json');
  const { env, run = '' } = stepsOf(post).fallback;
  const { status, stdout, stderr } = spawnSync('bash', ['-euo', 'pipefail', '-c', run], {
    encoding: 'utf8',
    env: {
      PATH: `${bin}:${process.env['PATH']}`,
      CURL_LOG: log,
      CURL_EXIT: String(exit),
      WEBHOOK: webhook,
      TEXT: resolve(env?.['TEXT']),
      RUN: resolve(env?.['RUN']),
    },
  });
  const call = JSON.parse(readFileSync(log, 'utf8')) as {
    args: string[];
    config: string;
    payload: unknown;
  };
  return { status, output: stdout + stderr, ...call };
}

for (const [post, text] of [
  [
    ci,
    ':rotating_light: CI of example/gateway did not pass on main. The CI job ended with cancelled.',
  ],
  [
    security,
    ':rotating_light: Security alert: the weekly security scan of example/gateway could not post ' +
      "its results, so nothing is known about this week's scan.",
  ],
] as const) {
  test(`the fallback of ${post.file} posts its text and hides the webhook`, (context) => {
    const call = runFallback(context, post, 0);
    assert.equal(call.status, 0, call.output);
    const link = '<https://github.com/example/gateway/actions/runs/42|View the run>';
    assert.deepEqual(call.payload, { text: `${text} ${link}` });
    assert.equal(call.config, `url = "${webhook}"\n`);
    assert.doesNotMatch(call.args.join(' ') + call.output, /hooks\.slack\.com/u);
  });
}

test('the fallback fails when Slack refuses it, without printing the webhook', (context) => {
  const { status, output } = runFallback(context, ci, 22);
  assert.equal(status, 22);
  assert.doesNotMatch(output, /hooks\.slack\.com/u);
});

test('the CI alert runs on main whenever the CI job did not pass', () => {
  const { needs, if: condition } = jobOf(ci);
  assert.equal(needs, 'ci');
  assert.equal(
    condition,
    "always() && github.ref == 'refs/heads/main' && needs.ci.result != 'success'",
  );
});

test('the security message covers every scan and reads the report that the audit saves', () => {
  const { audit, notify, ...others } = jobs('security.yml');
  assert.ok(audit && notify);
  assert.deepEqual(notify.needs, ['audit', ...Object.keys(others)]);
  assert.equal(notify.if, expression("always() && github.ref == 'refs/heads/main'"));

  const saved = audit.steps.find(({ uses }) => uses?.startsWith('actions/upload-artifact@'));
  const download = notify.steps.find(({ id }) => id === 'download');
  assert.equal(download?.if, expression('always()'));
  assert.equal(download['continue-on-error'], true);
  assert.deepEqual(download.with, {
    name: saved?.with?.['name'],
    path: `${expression('runner.temp')}/audit`,
  });
  assert.equal(notify.steps.find(({ id }) => id === 'queue')?.if, expression('always()'));

  const { parts = [] } = configOf(security);
  assert.deepEqual(
    parts.map(({ type, job, step, file }) => [type, job, step, file]),
    [
      [
        'report',
        'audit',
        'download',
        `{env.RUNNER_TEMP}/audit/${basename(String(saved?.with?.['path']))}`,
      ],
      ['gitleaks', 'gitleaks', undefined, undefined],
      ['dependabot-queue', undefined, 'queue', undefined],
    ],
  );
});
