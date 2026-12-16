import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchStats, normalize, parseBody } from '../provider.mjs';
import { limits } from '../config.mjs';

const payload = {
  totalContributions: 8421,
  currentStreak: { length: 42 },
  longestStreak: { length: 127 },
};
const json = (body = payload, headers = {}) => new Response(JSON.stringify(body), {
  headers: { 'content-type': 'application/json; charset=UTF-8', ...headers },
});
const url = 'https://streak-stats.demolab.com/?user=joshfisidi&type=json&mode=daily&timezone=America%2FToronto';

test('one fixed, anonymous request per normal run with daily Toronto semantics', async () => {
  const calls = [];
  const result = await fetchStats({ request: async (...args) => {
    calls.push(args);
    return json({ ...payload, mode: 'daily', excludedDays: [], firstContribution: '2010-02-01' });
  } });
  assert.equal(calls.length, 1);
  const [[target, options]] = calls;
  assert.equal(String(target), url);
  assert.deepEqual(options.headers, { Accept: 'application/json' });
  assert.equal(options.credentials, 'omit');
  assert.equal(options.redirect, 'manual');
  assert.ok(options.signal instanceof AbortSignal);
  assert.equal(limits.timeoutMs, 10000);
  assert.deepEqual(result, { total: 8421, current: 42, longest: 127 });
});

test('strict provider subset rejects coercion, incompatible counts, exclusions and all-zero history', () => {
  const invalid = [null, undefined, false, true, [], 0, '0', 'error', {}, new Date(), Object.create(null),
    { ...payload, error: null }, { ...payload, errors: [] }, { ...payload, mode: 'weekly' },
    { ...payload, mode: null }, { ...payload, excludedDays: ['Sat'] }, { ...payload, excludedDays: '' },
    { ...payload, totalContributions: 126 }, { ...payload, currentStreak: { length: 128 } },
    { ...payload, currentStreak: [] }, { ...payload, longestStreak: null },
    { totalContributions: 0, currentStreak: { length: 0 }, longestStreak: { length: 0 } }];
  for (const value of [null, undefined, true, false, '', '0', '42', [], {}, 42n, NaN, Infinity,
    -Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    invalid.push({ ...payload, totalContributions: value }, { ...payload, currentStreak: { length: value } },
      { ...payload, longestStreak: { length: value } });
  }
  for (const data of invalid) assert.throws(() => normalize(data), { code: 'SOURCE_SCHEMA' });
  assert.equal(normalize({ ...payload, currentStreak: { length: 0 } }).current, 0);
});

test('64 KiB limit applies to declared size, actual streamed bytes and fixture data', async () => {
  const bytes = Buffer.from(JSON.stringify(payload).padEnd(65536));
  assert.equal(parseBody(bytes).current, 42);
  assert.throws(() => parseBody(Buffer.concat([bytes, Buffer.from(' ')])), { code: 'SOURCE_SIZE' });
  assert.throws(() => parseBody(Buffer.from([0xff, 0x7b, 0x7d])), { code: 'SOURCE_SCHEMA' });
  const stream = new ReadableStream({ start(controller) {
    controller.enqueue(bytes);
    controller.enqueue(Buffer.from(' '));
    controller.close();
  } });
  for (const response of [json(payload, { 'content-length': '65537' }),
    new Response(stream, { headers: { 'content-type': 'application/json' } })]) {
    await assert.rejects(fetchStats({ request: async () => response }), { code: 'SOURCE_SIZE' });
  }
});

for (const [name, problem, code] of [
  ['429', () => new Response('', { status: 429 }), 'SOURCE_HTTP'],
  ['503', () => new Response('', { status: 503 }), 'SOURCE_HTTP'],
  ['timeout', () => { throw new DOMException('timeout', 'TimeoutError'); }, 'SOURCE_TIMEOUT'],
  ['wrapped timeout', () => {
    throw new TypeError('fetch failed', { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } });
  }, 'SOURCE_TIMEOUT'],
]) {
  test(name + ' retries at 2 and 6 seconds, capped at three attempts', async () => {
    const waits = [];
    let calls = 0;
    const options = { request: async () => { calls++; return problem(); }, wait: ms => waits.push(ms) };
    await assert.rejects(fetchStats(options), { code });
    assert.deepEqual(waits, [2000, 6000]);
    assert.equal(calls, 3);
    let recovered = 0;
    const m = await fetchStats({ ...options, request: async () => ++recovered === 3 ? json() : problem() });
    assert.equal(m.current, 42);
    assert.equal(recovered, 3);
  });
}

test('respect seconds and HTTP date Retry-After, defer over 30 seconds', async () => {
  const start = Date.parse('2026-12-16T10:00:00Z');
  for (const [value, expected] of [['1', 2000], ['30', 30000], ['Wed, 16 Dec 2026 10:00:15 GMT', 15000],
    ['31', null], ['Wed, 16 Dec 2026 10:00:40 GMT', null]]) {
    const waits = [];
    let calls = 0;
    const promise = fetchStats({ now: () => start, wait: ms => waits.push(ms),
      request: async () => ++calls === 1
        ? new Response('', { status: 429, headers: { 'retry-after': value } }) : json() });
    if (expected) assert.equal((await promise).current, 42);
    else await assert.rejects(promise, { code: 'SOURCE_HTTP' });
    assert.deepEqual(waits, expected ? [expected] : []);
    assert.equal(calls, expected ? 2 : 1);
  }
});

const local = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

// Simulated provider snapshots across Toronto boundaries. The adapter accepts
// the source's daily counts, even when UTC and local dates differ.
for (const [utc, date, time, end, length] of [
  ['2024-03-01T04:59Z', '2024-02-29', '23:59', '2024-02-29', 6],
  ['2024-03-01T05:00Z', '2024-03-01', '00:00', '2024-02-29', 6],
  ['2024-03-01T05:05Z', '2024-03-01', '00:05', '2024-03-01', 7],
  ['2026-03-08T06:59Z', '2026-03-08', '01:59', '2026-03-07', 29],
  ['2026-03-08T07:00Z', '2026-03-08', '03:00', '2026-03-08', 30],
  ['2026-11-01T05:59Z', '2026-11-01', '01:59', '2026-10-31', 89],
  ['2026-11-01T06:00Z', '2026-11-01', '01:00', '2026-10-31', 89],
  ['2027-01-01T04:59Z', '2026-12-31', '23:59', '2026-12-31', 42],
  ['2027-01-01T05:01Z', '2027-01-01', '00:01', '2026-12-31', 42],
  ['2027-01-02T05:01Z', '2027-01-02', '00:01', '2027-01-02', 0],
]) {
  test(`Toronto ${date} ${time} preserves provider count ${length}`, async () => {
    const parts = Object.fromEntries(local.formatToParts(new Date(utc)).map(p => [p.type, p.value]));
    assert.equal([parts.year, parts.month, parts.day].join('-'), date);
    assert.equal([parts.hour, parts.minute].join(':'), time);
    let target;
    const metrics = await fetchStats({ now: () => Date.parse(utc), request: async u => {
      target = String(u);
      return json({ ...payload, currentStreak: { end, length } });
    } });
    assert.equal(target, url);
    assert.deepEqual(metrics, { current: length, longest: 127, total: 8421 });
  });
}
