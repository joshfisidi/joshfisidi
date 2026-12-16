import test from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../main.mjs';
import { StreakError, repo } from '../config.mjs';
import { digest } from '../publish.mjs';
import { render, priorCount } from '../render.mjs';

const env = {
  GITHUB_ACTIONS: 'true', GITHUB_REF: 'refs/heads/main', GITHUB_REPOSITORY: repo,
  GITHUB_EVENT_NAME: 'schedule', GITHUB_API_URL: 'https://api.github.com', GH_TOKEN: 'mock-only',
};
const manual = { ...env, GITHUB_EVENT_NAME: 'workflow_dispatch', BOOTSTRAP: 'true' };
const ref = 'refs/heads/streak-assets';
const headPath = '/git/ref/heads/streak-assets';
const updatePath = '/git/refs/heads/streak-assets';
const initial = '1'.repeat(40);
const commit = '2'.repeat(40);
const blob = '3'.repeat(40);
const tree = '4'.repeat(40);
const bot = { name: 'github-actions[bot]', email: '41898282+github-actions[bot]@users.noreply.github.com' };
const account = { login: 'github-actions[bot]', id: 41898282, type: 'Bot' };
const signingAccount = { login: 'web-flow', id: 19864447, type: 'User' };
const valid = { verified: true, reason: 'valid' };
const counts = (current, total = 8421) => ({ total, current, longest: 127 });
const response = (current, total = 8421) => Response.json({
  mode: 'daily', totalContributions: total, currentStreak: { length: current }, longestStreak: { length: 127 },
});

// In-memory, synchronous Git API. Record every write, including unreachable objects.
function setup(current = 42, behavior = {}) {
  const git = {
    head: current === null ? null : initial,
    card: current === null ? null : Buffer.from(render(counts(current))),
    writes: [], calls: [], waits: [], logs: [],
  };
  let pending;
  function api(method, path, body) {
    git.calls.push({ method, path });
    if (method !== 'GET') git.writes.push({ method, path, body });
    const override = behavior.intercept?.(method, path, body);
    if (override !== undefined) return override;
    if (method === 'GET') {
      if (!path) return { full_name: repo, default_branch: 'main' };
      if (path === '/commits/' + commit) {
        return { sha: commit, author: account, committer: account, commit: { verification: valid } };
      }
      if (path === headPath) {
        if (!git.head) throw new StreakError('NOT_FOUND');
        return { ref, object: { type: 'commit', sha: git.head } };
      }
      if (path === '/git/matching-refs/heads/streak-assets') return [];
      if (path === '/git/trees/' + git.head) {
        return { truncated: false, tree: [{
          type: 'blob', path: 'streak.svg', mode: '100644', sha: blob, size: git.card.length,
        }] };
      }
      if (path === '/git/blobs/' + blob) return {
        sha: blob, size: git.card.length, encoding: 'base64', content: git.card.toString('base64'),
      };
    }
    if (method === 'POST' && path === '/git/blobs') {
      pending = Buffer.from(body.content, 'base64');
      return { sha: blob };
    }
    if (method === 'POST' && path === '/git/trees') return { sha: tree };
    if (method === 'POST' && path === '/git/commits') return { sha: commit, author: bot, committer: bot };
    if ((method === 'PATCH' && path === updatePath) || (method === 'POST' && path === '/git/refs')) {
      if (behavior.conflict) throw new StreakError('REF_CONFLICT');
      if (!behavior.dropWrite) {
        git.head = commit;
        git.card = behavior.corrupt ? Buffer.from(render(counts(1))) : pending;
      }
      if (behavior.timeout) throw new StreakError('PUBLISH_TIMEOUT');
      return { ref, object: { sha: git.head } };
    }
    throw new Error('Unexpected Git API call');
  }
  git.execute = (responses, options = {}) => run(['--publish'], {
    env, api, wait: async ms => git.waits.push(ms), log: msg => git.logs.push(msg),
    request: async () => {
      const item = responses.shift();
      if (item instanceof Error) throw item;
      return typeof item === 'number' ? response(item) : item;
    },
    ...options,
  });
  return git;
}

test('first publication needs confirmed absence and explicit manual bootstrap, never overwrites an existing ref', async () => {
  const git = setup(null);
  assert.equal((await git.execute([42])).errorCode, 'ASSET_MISSING');
  assert.equal((await git.execute([42], { env: { ...env, BOOTSTRAP: 'true' } })).errorCode, 'PUBLISH_DENIED');
  assert.equal(git.writes.length, 0);
  const result = await git.execute([42], { env: manual });
  assert.equal(result.outcome, 'published');
  assert.equal(result.previous, null);
  assert.deepEqual(git.writes[2].body.parents, []);
  assert.deepEqual(git.writes[3], { method: 'POST', path: '/git/refs', body: { ref, sha: commit } });
  assert.equal((await git.execute([43], { env: manual })).errorCode, 'REF_CONFLICT');
  assert.equal(git.writes.length, 4);
});

test('failed first fetch cannot create the asset branch', async () => {
  const git = setup(null);
  assert.equal((await git.execute([Response.json({})], { env: manual })).errorCode, 'SOURCE_SCHEMA');
  assert.equal(git.head, null);
  assert.deepEqual(git.writes, []);
});

test('promotion at Toronto midnight, no empty-morning reset and no writes on repeated bytes', async () => {
  const git = setup(29);
  for (const [utc, current, outcome] of [
    ['2026-07-09T03:59Z', 29, 'unchanged'],
    ['2026-07-09T04:00Z', 29, 'unchanged'],
    ['2026-07-09T04:01Z', 30, 'published'],
    ['2026-07-09T10:01Z', 30, 'unchanged'],
  ]) {
    const before = git.writes.length;
    const result = await git.execute([current], { now: () => Date.parse(utc) });
    assert.equal(result.outcome, outcome);
    assert.equal(result.tier, current === 30 ? 'Dedicated' : 'Consistent');
    assert.equal(result.attempts, 1);
    assert.equal(git.writes.length - before, outcome === 'published' ? 4 : 0);
    assert.equal(result.sha256, digest(git.card));
    assert.equal(result.commit, git.head);
    assert.equal(priorCount(git.card), current);
  }
  assert.deepEqual(git.waits, []);
  const [file, snapshot, change, update] = git.writes;
  assert.equal(file.path, '/git/blobs');
  assert.deepEqual(snapshot.body, { tree: [{ path: 'streak.svg', type: 'blob', mode: '100644', sha: blob }] });
  assert.deepEqual(change.body, { message: 'Refresh GitHub streak card', tree, parents: [initial] });
  assert.deepEqual(update, { method: 'PATCH', path: updatePath, body: { sha: commit, force: false } });
  assert.ok(git.calls.some(call => call.path === '/git/trees/' + commit));
});

test('Toronto winter midnight missed day 42 → 0, then 0 → 43 late correction restores Dedicated', async () => {
  const git = setup();
  const grace = await git.execute([42], { now: () => Date.parse('2027-01-02T04:59Z') });
  assert.equal(grace.outcome, 'unchanged');
  const reset = await git.execute([0, response(0, 8422)], { now: () => Date.parse('2027-01-02T05:00Z') });
  assert.equal(reset.outcome, 'published');
  assert.equal(reset.tier, 'Inactive');
  assert.equal(reset.previous, 42);
  assert.equal(reset.attempts, 2);
  assert.deepEqual(git.waits, [60000]);
  assert.match(git.logs[0], /42 to 0/);
  assert.equal(git.card.toString(), render(counts(0, 8422)));
  const fixed = await git.execute([response(43, 8430)]);
  assert.equal(fixed.previous, 0);
  assert.equal(fixed.tier, 'Dedicated');
  assert.equal(fixed.milestone, '47 days to Elite');
  assert.equal(fixed.attempts, 1);
  assert.equal(git.card.toString(), render(counts(43, 8430)));
});

test('a smaller nonzero value also requires confirmation, even within one tier', async () => {
  const git = setup(9);
  assert.equal((await git.execute([8, 8])).outcome, 'published');
  assert.deepEqual(git.waits, [60000]);
  assert.equal(priorCount(git.card), 8);
});

const timeout = () => new DOMException('timeout', 'TimeoutError');
for (const [name, make, errorCode, waits] of [
  ['network failure ECONNRESET', () => [new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } })], 'SOURCE_NETWORK', []],
  ['timeout', () => [timeout(), timeout(), timeout()], 'SOURCE_TIMEOUT', [2000, 6000]],
  ['HTTP 429', () => Array.from({ length: 3 }, () => new Response('', { status: 429 })), 'SOURCE_HTTP', [2000, 6000]],
  ['HTTP 500', () => Array.from({ length: 3 }, () => new Response('', { status: 500 })), 'SOURCE_HTTP', [2000, 6000]],
  ['HTTP 404', () => [new Response('', { status: 404 })], 'SOURCE_HTTP', []],
  ['redirect', () => [Response.redirect('https://example.org')], 'SOURCE_HTTP', []],
  ['200 HTML', () => [new Response('<html/>', { headers: { 'content-type': 'text/html' } })], 'SOURCE_SCHEMA', []],
  ['bad JSON', () => [new Response('{', { headers: { 'content-type': 'application/json' } })], 'SOURCE_SCHEMA', []],
  ['missing fields', () => [Response.json({ mode: 'daily' })], 'SOURCE_SCHEMA', []],
  ['zero history', () => [Response.json({ totalContributions: 0, currentStreak: { length: 0 }, longestStreak: { length: 0 } })], 'SOURCE_SCHEMA', []],
  ['oversize', () => [Response.json('x'.repeat(65536))], 'SOURCE_SIZE', []],
  ['unconfirmed reset', () => [0, 42], 'RESET_UNCONFIRMED', [60000]],
  ['nonzero disagreement', () => [40, 41], 'RESET_UNCONFIRMED', [60000]],
  ['failure during confirmation', () => [0, new TypeError('offline')], 'SOURCE_NETWORK', [60000]],
]) {
  test(name + ' preserves previous ref and SVG without writing any objects', async () => {
    const git = setup();
    const old = Buffer.from(git.card);
    const result = await git.execute(make());
    assert.equal(result.outcome, 'failed');
    assert.equal(result.errorCode, errorCode);
    if (errorCode === 'RESET_UNCONFIRMED') assert.match(result.detail, /0 and 42|40 and 41/);
    assert.equal(result.attempts, waits.length + 1);
    assert.deepEqual(git.waits, waits);
    assert.deepEqual(git.writes, []);
    assert.equal(git.head, initial);
    assert.deepEqual(git.card, old);
    assert.doesNotMatch(JSON.stringify(result), /mock-only|<html|ECONNRESET/);
  });
}

test('reject fixture publication, untrusted refs, unexpected repository, contexts or credentials', async () => {
  const git = setup();
  for (const arg of [['--fixture', 'secret'], ['--dry-run'], ['--out', 'foo.svg']]) {
    const result = await run(['--publish', ...arg], { env });
    assert.equal(result.errorCode, 'USAGE');
  }
  for (const override of [{ GITHUB_REF: 'refs/tags/main' }, { GITHUB_REF: 'refs/heads/gh-pages' },
    { GITHUB_REF: 'refs/heads/streak-assets' }, { GITHUB_ACTIONS: 'false' }, { GITHUB_REPOSITORY: 'other/other' },
    { GITHUB_EVENT_NAME: 'pull_request' }, { GITHUB_API_URL: 'https://example.org' }, { GH_TOKEN: '' }]) {
    assert.equal((await git.execute([43], { env: { ...env, ...override } })).errorCode, 'PUBLISH_DENIED');
  }
  assert.deepEqual(git.calls, []);
});

test('authorization failures and unexpected state are never mistaken for a missing branch', async () => {
  for (const [path, override] of [
    ['', { full_name: repo, default_branch: 'streak-assets' }],
    [headPath, new StreakError('PUBLISH_DENIED')],
    [headPath, { ref: 'refs/heads/main', object: { type: 'commit', sha: initial } }],
    ['/git/trees/' + initial, { truncated: false, tree: [] }],
    ['/git/trees/' + initial, { truncated: false, tree: [{}, {}] }],
    ['/git/trees/' + initial, { truncated: true, tree: [{}] }],
    ['/git/blobs/' + blob, new StreakError('NOT_FOUND')],
  ]) {
    const git = setup(42, { intercept(method, target) {
      if (path !== target) return;
      if (override instanceof Error) throw override;
      return override;
    } });
    const result = await git.execute([43]);
    assert.equal(result.outcome, 'failed');
    assert.equal(result.attempts, 0);
    assert.deepEqual(git.writes, []);
  }
  const corrupt = setup();
  corrupt.card = Buffer.from('<svg data-current="0"/>');
  assert.equal((await corrupt.execute([0, 0])).errorCode, 'ASSET_INVALID');
  assert.deepEqual(corrupt.writes, []);
});

test('XML, size or geometry validation failure blocks every Git write', async () => {
  for (const build of [() => '<svg>', () => ' '.repeat(20480),
    m => render(m).replace('width="640"', 'width="10"')]) {
    const git = setup();
    assert.equal((await git.execute([43], { build })).errorCode, 'SVG_INVALID');
    assert.deepEqual(git.writes, []);
  }
});

test('no ref overwrite on conflict, write denial or unexpected author', async () => {
  for (const behavior of [
    { conflict: true },
    { intercept: (_, path) => { if (path === updatePath) throw new StreakError('PUBLISH_DENIED'); } },
    { intercept: (_, path) => path === '/commits/' + commit ?
      { sha: commit, author: { type: 'User', login: 'human' }, committer: account } : undefined },
  ]) {
    const git = setup(42, behavior);
    assert.equal((await git.execute([43])).errorCode, behavior.conflict ? 'REF_CONFLICT' : 'PUBLISH_DENIED');
    assert.equal(git.head, initial);
    assert.equal(priorCount(git.card), 42);
    assert.ok(git.writes.filter(w => w.path === updatePath).length <= 1);
  }
});

// GitHub's Git database returns names/emails, while GET /commits/{sha}
// includes the linked accounts. Keep the two response shapes distinct.
function signedCommit(overrides = {}) {
  return setup(42, { intercept(method, path) {
    if (method === 'POST' && path === '/git/commits') return {
      sha: commit, author: bot, committer: { name: 'GitHub', email: 'noreply@github.com' }, verification: valid,
    };
    if (method === 'GET' && path === '/commits/' + commit) return {
      sha: commit, author: account, committer: signingAccount, commit: { verification: valid }, ...overrides,
    };
  } });
}

test('GitHub-signed Actions commits verify by account before a non-forced update', async () => {
  const git = signedCommit();
  const result = await git.execute([43]);
  assert.equal(result.outcome, 'published');
  assert.equal(result.author, 'github-actions[bot]');
  assert.equal(result.committer, 'web-flow');
  const paths = git.calls.map(call => call.path);
  assert.ok(paths.indexOf('/commits/' + commit) < paths.indexOf(updatePath));
  assert.deepEqual(git.writes.at(-1).body, { sha: commit, force: false });
});

test('lookalike author, wrong signer, missing or invalid signature never move a ref', async () => {
  for (const overrides of [{ author: { ...account, id: 1 } }, { author: { ...account, type: 'User' } },
    { author: null }, { committer: { ...signingAccount, id: 1 } }, { committer: null }, { sha: initial },
    { commit: {} }, { commit: { verification: { verified: false, reason: 'unsigned' } } }]) {
    const git = signedCommit(overrides);
    assert.equal((await git.execute([43])).errorCode, 'PUBLISH_DENIED');
    assert.equal(git.head, initial);
    assert.ok(git.writes.every(write => !write.path.startsWith('/git/refs')));
  }
});

test('ref timeout is reconciled by reading the expected SHA, never replayed', async () => {
  for (const dropWrite of [false, true]) {
    const git = setup(42, { timeout: true, dropWrite });
    const result = await git.execute([43]);
    assert.equal(result.outcome, dropWrite ? 'failed' : 'published');
    if (dropWrite) assert.equal(result.errorCode, 'PUBLISH_TIMEOUT');
    assert.equal(git.writes.filter(w => w.path === updatePath).length, 1);
    assert.equal(priorCount(git.card), dropWrite ? 42 : 43);
  }
});

test('a post-write digest mismatch is a failed run and never triggers a blind rewrite', async () => {
  const git = setup(42, { corrupt: true });
  const result = await git.execute([43]);
  assert.equal(result.errorCode, 'VERIFY_FAILED');
  assert.equal(result.outcome, 'failed');
  assert.match(result.detail, new RegExp(commit));
  assert.equal(git.writes.length, 4);
});
