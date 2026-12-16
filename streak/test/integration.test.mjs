import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from '../main.mjs';
import { githubApi } from '../publish.mjs';

const main = fileURLToPath(new URL('../main.mjs', import.meta.url));
const fixture = fileURLToPath(new URL('fixtures/dedicated.json', import.meta.url));
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'streak-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('CLI defaults to dry run, emits a single JSON summary and exits nonzero on failures', t => {
  const dir = scratch(t);
  const out = join(dir, 'streak.svg');
  const summary = join(dir, 'job.md');
  const before = readFileSync(new URL('fixtures/42.svg', import.meta.url));
  const cli = (...args) => {
    const result = spawnSync(process.execPath, [main, ...args], {
      encoding: 'utf8', env: { PATH: process.env.PATH, GITHUB_STEP_SUMMARY: summary },
    });
    const report = JSON.parse(result.stdout);
    assert.equal(result.stdout.split('\n').length, 2);
    assert.ok(Number.isFinite(Date.parse(report.utc)) && report.durationMs >= 0);
    return { status: result.status, ...report };
  };
  const first = cli('--fixture', fixture, '--out', out);
  assert.equal(first.status, 0);
  assert.equal(first.outcome, 'dry-run');
  assert.equal(first.attempts, 0);
  assert.equal(first.current, 42);
  assert.equal(first.tier, 'Dedicated');
  assert.deepEqual(readFileSync(out), before);
  const inode = statSync(out).ino;
  const repeat = cli('--dry-run', '--fixture', fixture, '--out', out);
  assert.equal(repeat.status, 0);
  assert.equal(first.sha256, repeat.sha256);
  assert.equal(statSync(out).ino, inode);
  assert.ok(readFileSync(summary, 'utf8').includes(first.sha256));
  assert.equal(cli('--publish').status, 1);
  assert.equal(cli('--publish', '--fixture', fixture).errorCode, 'USAGE');
  assert.equal(cli('--unknown').status, 1);
  const invalid = join(dir, 'bad.json');
  writeFileSync(invalid, '{}');
  assert.equal(cli('--fixture', invalid, '--out', out).status, 1);
  assert.deepEqual(readFileSync(out), before);
  assert.equal(cli('--fixture', fixture, '--out', join(dir, 'readme.md')).status, 1);
});

test('a non-timeout network error preserves the actual local card byte-for-byte with one attempt', async t => {
  const out = join(scratch(t), 'prior.svg');
  const before = readFileSync(new URL('fixtures/42.svg', import.meta.url));
  writeFileSync(out, before);
  const waits = [];
  const result = await run(['--dry-run', '--out', out], {
    request: async () => { throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } }); },
    wait: ms => waits.push(ms),
  });
  assert.equal(result.previous, 42);
  assert.equal(result.attempts, 1);
  assert.equal(result.errorCode, 'SOURCE_NETWORK');
  assert.deepEqual(waits, []);
  assert.deepEqual(readFileSync(out), before);
});

test('GitHub transport uses fixed origin, argument arrays and stdin with no credential in argv', () => {
  let invocation;
  const call = githubApi('mock-only', (file, args, options) => {
    invocation = { file, args, options };
    return { status: 0, stdout: 'HTTP/2.0 201 Created\r\nX-Test: ok\r\n\r\n{"ok":true}', stderr: '' };
  });
  const body = { content: 'untrusted && value' };
  assert.deepEqual(call('POST', '/git/blobs', body), { ok: true });
  assert.equal(invocation.file, 'gh');
  assert.deepEqual(invocation.args, ['api', '--hostname', 'github.com', '--include', '--method', 'POST',
    'repos/joshfisidi/joshfisidi/git/blobs', '--input', '-']);
  assert.equal(invocation.options.shell, undefined);
  assert.deepEqual(JSON.parse(invocation.options.input), body);
  assert.equal(invocation.options.env.GH_TOKEN, 'mock-only');
});

test('GitHub transport distinguishes missing, denied, conflict, malformed and timed-out responses', () => {
  for (const [status, code] of [[404, 'NOT_FOUND'], [401, 'PUBLISH_DENIED'], [403, 'PUBLISH_DENIED'],
    [409, 'REF_CONFLICT'], [422, 'REF_CONFLICT'], [500, 'GITHUB_API'], [200, 'GITHUB_API'], [0, 'PUBLISH_TIMEOUT']]) {
    const call = githubApi('mock', () => ({ status: status === 200 ? 0 : 1,
      stdout: `HTTP/2.0 ${status} response\n\ninvalid`, stderr: status ? 'denied' : 'context deadline exceeded' }));
    assert.throws(() => call('GET', ''), { code });
  }
});

test('workflow is serialized, pinned, test-gated, default-branch only and never triggered by a PR', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/streak.yml', import.meta.url), 'utf8');
  assert.match(workflow, /cron: '17 \*\/6 \* \* \*'/);
  assert.match(workflow, /workflow_dispatch:[\s\S]*bootstrap:[\s\S]*type: boolean\s+default: false/);
  assert.match(workflow, /permissions:\s+contents: write\s+concurrency:/);
  assert.match(workflow, /group: profile-streak\s+cancel-in-progress: false/);
  assert.match(workflow, /github\.ref == 'refs\/heads\/main' && github\.ref_name == github\.event\.repository\.default_branch/);
  assert.doesNotMatch(workflow, /pull_request|push:|secrets\.|force: true/);
  assert.equal(workflow.match(/uses: actions\/(checkout|setup-node)@[a-f0-9]{40}\b/g).length, 2);
  assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /node-version: '24\.21\.0'/);
  assert.match(workflow, /timeout-minutes: 5/);
  assert.match(workflow, /node --test streak\/test\/\*\.test\.mjs[\s\S]*exit 1[\s\S]*node streak\/main\.mjs --publish/);
  assert.equal(workflow.match(/github\.token/g).length, 1);
  assert.match(workflow, /BOOTSTRAP: \$\{\{ inputs.bootstrap \|\| false \}\}/);
});
