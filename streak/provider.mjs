import { setTimeout as sleep } from 'node:timers/promises';
import { user, provider, timezone, limits, StreakError } from './config.mjs';

function object(value) {
  return value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
}

function schema(ok, field) {
  if (!ok) throw new StreakError('SOURCE_SCHEMA', 'Invalid Streak Stats field ' + field);
}

export function normalize(data) {
  schema(object(data) && !('error' in data) && !('errors' in data), 'response');
  schema(!('mode' in data) || data.mode === 'daily', 'mode');
  schema(!('excludedDays' in data) ||
    (Array.isArray(data.excludedDays) && data.excludedDays.length === 0), 'excludedDays');

  const count = (value, field) => {
    schema(Number.isSafeInteger(value) && value >= 0, field);
    return value;
  };
  const length = field => {
    schema(object(data[field]), field);
    return count(data[field].length, field + '.length');
  };
  const total = count(data.totalContributions, 'totalContributions');
  const current = length('currentStreak');
  const longest = length('longestStreak');
  schema(current <= longest && longest <= total, 'current <= longest <= total');
  schema(total !== 0, 'all-zero history');
  return { total, current, longest };
}

export function parseBody(bytes) {
  if (bytes.length > limits.jsonBytes) throw new StreakError('SOURCE_SIZE');
  let data;
  try {
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new StreakError('SOURCE_SCHEMA', 'Malformed JSON response');
  }
  return normalize(data);
}

async function read(response) {
  if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new StreakError('SOURCE_SCHEMA', 'HTTP 200 without JSON content type');
  }
  if (Number(response.headers.get('content-length')) > limits.jsonBytes) {
    throw new StreakError('SOURCE_SIZE');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > limits.jsonBytes) throw new StreakError('SOURCE_SIZE');
    chunks.push(chunk);
  }
  return parseBody(Buffer.concat(chunks));
}

function retryAfter(value, now) {
  if (!value) return 0;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now()) : 0;
}

// Toronto rollover, yesterday's grace period and contribution visibility belong
// to Streak Stats. Do not reconstruct a calendar from optional date fields.
export async function fetchStats({
  request = fetch, wait = sleep, now = Date.now, onAttempt = () => {},
} = {}) {
  const url = new URL(provider);
  url.search = new URLSearchParams({ user, type: 'json', mode: 'daily', timezone });
  for (let i = 0; ; i++) {
    onAttempt();
    const signal = AbortSignal.timeout(limits.timeoutMs);
    let failure;
    let backoff = 0;
    try {
      const response = await request(url, {
        signal, redirect: 'manual', credentials: 'omit', cache: 'no-store',
        headers: { Accept: 'application/json' },
      });
      if (response.status === 200) return await read(response);
      await response.body?.cancel();
      failure = new StreakError('SOURCE_HTTP', 'HTTP ' + response.status);
      if (response.status !== 429 && (response.status < 500 || response.status > 599)) throw failure;
      backoff = retryAfter(response.headers.get('retry-after'), now);
    } catch (error) {
      if (error instanceof StreakError) throw error;
      const timedOut = signal.aborted || error.name === 'TimeoutError' ||
        ['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']
          .includes(error.cause?.code ?? error.code);
      if (!timedOut) throw new StreakError('SOURCE_NETWORK');
      failure = new StreakError('SOURCE_TIMEOUT');
    }
    if (i === limits.retryMs.length || backoff > limits.maxRetryMs) throw failure;
    await wait(Math.max(limits.retryMs[i], backoff));
  }
}

export async function confirmedStats(previous, options) {
  const first = await fetchStats(options);
  if (previous === null || first.current >= previous) return first;
  options.log(`Checking decrease from ${previous} to ${first.current} after 60 seconds`);
  await options.wait(limits.confirmMs);
  const second = await fetchStats(options);
  if (second.current !== first.current) {
    throw new StreakError('RESET_UNCONFIRMED', `Inconsistent counts ${first.current} and ${second.current}`);
  }
  return second;
}
