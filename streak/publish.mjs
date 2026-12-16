import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { repo, branch, file, limits, StreakError } from './config.mjs';
import { priorCount } from './render.mjs';

const ref = 'refs/heads/' + branch;
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');

export function authorize(env) {
  if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_REPOSITORY !== repo ||
      env.GITHUB_REF !== 'refs/heads/main' || env.GITHUB_API_URL !== 'https://api.github.com' ||
      !['schedule', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME) || !env.GH_TOKEN) {
    throw new StreakError('PUBLISH_DENIED', 'Expected a trusted profile workflow on main');
  }
  const bootstrap = env.BOOTSTRAP === 'true';
  if (bootstrap && env.GITHUB_EVENT_NAME !== 'workflow_dispatch') {
    throw new StreakError('PUBLISH_DENIED', 'Bootstrap requires manual dispatch');
  }
  return bootstrap;
}

// Only the publisher gets the workflow token. No shell, arbitrary API origin,
// automatic write retries, user-supplied repository, ref or commit identity.
export function githubApi(token, execute = spawnSync) {
  return (method, path, body) => {
    const args = ['api', '--hostname', 'github.com', '--include', '--method', method,
      'repos/' + repo + path];
    if (body) args.push('--input', '-');
    const result = execute('gh', args, {
      encoding: 'utf8', timeout: 12_000, input: body && JSON.stringify(body),
      env: { PATH: process.env.PATH, HOME: process.env.HOME, GH_TOKEN: token, GH_PROMPT_DISABLED: '1' },
    });
    if (result.error?.code === 'ETIMEDOUT' || /timed out|timeout|deadline exceeded/i.test(result.stderr)) {
      throw new StreakError('PUBLISH_TIMEOUT');
    }
    const status = Number(result.stdout?.match(/^HTTP\/\S+ (\d{3})/i)?.[1]);
    if (status === 404) throw new StreakError('NOT_FOUND');
    if (status === 401 || status === 403) throw new StreakError('PUBLISH_DENIED');
    if (status === 409 || status === 422) throw new StreakError('REF_CONFLICT');
    if (result.status !== 0 || !(status >= 200 && status < 300)) {
      throw new StreakError('GITHUB_API', `GitHub API ${method} failed (HTTP ${status || 'unknown'})`);
    }
    try {
      return JSON.parse(result.stdout.split(/\r?\n\r?\n/).slice(1).join('\n'));
    } catch {
      throw new StreakError('GITHUB_API', 'Unexpected GitHub response');
    }
  };
}

function sha(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{40}$/.test(value)) throw new StreakError('GITHUB_API');
  return value;
}

function readHead(api) {
  const head = api('GET', '/git/ref/heads/' + branch);
  if (head.ref !== ref || head.object?.type !== 'commit') throw new StreakError('ASSET_INVALID');
  return sha(head.object.sha);
}

function readAsset(api, commit) {
  const tree = api('GET', '/git/trees/' + sha(commit));
  const entry = tree.tree?.[0];
  if (tree.truncated !== false || !Array.isArray(tree.tree) || tree.tree.length !== 1 ||
      entry?.path !== file || entry.mode !== '100644' || entry.type !== 'blob' ||
      !Number.isSafeInteger(entry.size) || entry.size < 1 || entry.size >= limits.svgBytes) {
    throw new StreakError('ASSET_INVALID', 'Unexpected asset tree or file size');
  }
  const blob = api('GET', '/git/blobs/' + sha(entry.sha));
  if (blob.sha !== entry.sha || blob.encoding !== 'base64' || blob.size !== entry.size ||
      typeof blob.content !== 'string') throw new StreakError('ASSET_INVALID');
  const bytes = Buffer.from(blob.content, 'base64');
  if (bytes.length !== entry.size || bytes.toString('base64') !== blob.content.replace(/[\r\n]/g, '')) {
    throw new StreakError('ASSET_INVALID');
  }
  return bytes;
}

export function capture(api, bootstrap) {
  const info = api('GET', '');
  if (info.full_name !== repo || info.default_branch !== 'main') throw new StreakError('PUBLISH_DENIED');
  let head;
  try {
    head = readHead(api);
  } catch (error) {
    if (error.code !== 'NOT_FOUND') throw error;
    if (!bootstrap) throw new StreakError('ASSET_MISSING', 'Manual bootstrap required');
    // A 404 alone might mean insufficient access. Require a successful refs listing.
    const refs = api('GET', '/git/matching-refs/heads/' + branch);
    if (!Array.isArray(refs) || refs.some(row => row.ref === ref)) throw new StreakError('REF_CONFLICT');
    return { head: null, bytes: null, current: null };
  }
  if (bootstrap) throw new StreakError('REF_CONFLICT', 'Bootstrap refused on existing branch');
  const bytes = readAsset(api, head);
  return { head, bytes, current: priorCount(bytes) };
}

function isActionsBot(account) {
  return account?.type === 'Bot' && account.id === 41898282 && account.login === 'github-actions[bot]';
}

// The Git database response carries display names, not account identities.
// GitHub can sign the Actions bot's default commit as its web-flow account.
// Resolve both accounts and the signature before making the commit visible.
function checkIdentity(api, created) {
  const commit = sha(created.sha);
  const resolved = api('GET', '/commits/' + commit);
  const { author, committer } = resolved;
  const verification = resolved.commit?.verification;
  const githubSigned = committer?.login === 'web-flow' && committer.id === 19864447 &&
    created.committer?.name === 'GitHub' && created.committer.email === 'noreply@github.com' &&
    verification?.verified === true && verification.reason === 'valid';
  if (resolved.sha !== commit || !isActionsBot(author) || (!isActionsBot(committer) && !githubSigned)) {
    throw new StreakError('PUBLISH_DENIED', 'Unexpected commit identity or signature at ' + commit);
  }
  return { author: author.login, committer: committer.login };
}

export function publish(api, previous, bytes) {
  if (previous.bytes?.equals(bytes)) return { outcome: 'unchanged', commit: previous.head };
  const blob = api('POST', '/git/blobs', { encoding: 'base64', content: bytes.toString('base64') });
  const tree = api('POST', '/git/trees', {
    tree: [{ path: file, mode: '100644', type: 'blob', sha: sha(blob.sha) }],
  });
  const created = api('POST', '/git/commits', {
    message: 'Refresh GitHub streak card', tree: sha(tree.sha),
    parents: previous.head ? [previous.head] : [],
  });
  const commit = sha(created.sha);
  const identity = checkIdentity(api, created);
  try {
    if (previous.head) {
      api('PATCH', '/git/refs/heads/' + branch, { sha: commit, force: false });
    } else {
      api('POST', '/git/refs', { ref, sha: commit });
    }
  } catch (error) {
    if (error.code !== 'PUBLISH_TIMEOUT') throw error;
    // An accepted write can time out. Resolve it by observation, never by replay.
    if (readHead(api) !== commit) throw error;
  }
  if (readHead(api) !== commit) throw new StreakError('REF_CONFLICT');
  if (digest(readAsset(api, commit)) !== digest(bytes)) {
    throw new StreakError('VERIFY_FAILED', 'Published asset digest mismatch at ' + commit);
  }
  return { outcome: 'published', commit, ...identity };
}
