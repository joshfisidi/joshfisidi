import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { appendFile, lstat, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { limits, StreakError } from './config.mjs';
import { confirmedStats, parseBody } from './provider.mjs';
import { progression } from './tiers.mjs';
import { priorCount, render, validateSvg } from './render.mjs';
import { authorize, capture, digest, githubApi, publish } from './publish.mjs';

function parse(args) {
  let flags;
  try {
    flags = parseArgs({ args, options: {
      publish: { type: 'boolean' }, 'dry-run': { type: 'boolean' },
      fixture: { type: 'string' }, out: { type: 'string' },
    } }).values;
  } catch {
    throw new StreakError('USAGE');
  }
  if (flags.publish && (flags['dry-run'] || 'fixture' in flags || 'out' in flags)) {
    throw new StreakError('USAGE', 'Publish mode cannot use local files or dry run');
  }
  if (flags.fixture === '' || ('out' in flags && !flags.out.endsWith('.svg'))) {
    throw new StreakError('USAGE');
  }
  return flags;
}

async function localState(path) {
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size >= limits.svgBytes) throw new StreakError('ASSET_INVALID');
    const bytes = await readFile(path);
    return { bytes, current: priorCount(bytes) };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { bytes: null, current: null };
  }
}

async function saveLocal(path, bytes) {
  const temp = path + '.' + randomUUID();
  try {
    await writeFile(temp, bytes, { flag: 'wx' });
    await rename(temp, path);
  } finally {
    await unlink(temp).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}

export async function run(args, {
  env = process.env, request = fetch, wait = sleep, log = console.error,
  api, build = render, now = Date.now,
} = {}) {
  const start = now();
  const report = {
    utc: new Date(start).toISOString(), outcome: 'failed', attempts: 0, previous: null, commit: null,
  };
  try {
    const flags = parse(args);
    let state;
    if (flags.publish) {
      const bootstrap = authorize(env);
      api ??= githubApi(env.GH_TOKEN);
      state = capture(api, bootstrap);
      report.previousCommit = state.head;
    } else if (flags.out) {
      state = await localState(flags.out);
    }
    report.previous = state?.current ?? null;
    const metrics = flags.fixture ? parseBody(await readFile(flags.fixture)) :
      await confirmedStats(report.previous, {
        request, wait, log, now, onAttempt: () => report.attempts++,
      });
    const { tier, caption } = progression(metrics.current);
    Object.assign(report, metrics, { tier: tier.name, milestone: caption });
    const svg = build(metrics);
    validateSvg(svg, metrics);
    const bytes = Buffer.from(svg);
    report.sha256 = digest(bytes);
    if (flags.publish) {
      Object.assign(report, publish(api, state, bytes));
    } else {
      if (flags.out && !state.bytes?.equals(bytes)) await saveLocal(flags.out, bytes);
      report.outcome = 'dry-run';
    }
  } catch (error) {
    report.errorCode = error instanceof StreakError ? error.code : 'RUN_FAILED';
    report.detail = error instanceof StreakError ? error.message : 'Unexpected runtime or local file error';
  }
  report.durationMs = now() - start;
  return report;
}

if (import.meta.main) {
  const report = await run(process.argv.slice(2));
  const line = JSON.stringify(report);
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, '## GitHub streak tiers\n\n    ' + line + '\n');
  }
  if (report.outcome === 'failed') process.exitCode = 1;
}
