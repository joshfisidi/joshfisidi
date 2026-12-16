import test from 'node:test';
import assert from 'node:assert/strict';
import { progression, tiers } from '../tiers.mjs';

const thresholds = [
  [0, 'Inactive', '#808080'], [1, 'Initiated', '#FFFFFF'],
  [7, 'Consistent', '#22C55E'], [30, 'Dedicated', '#3B82F6'],
  [90, 'Elite', '#A855F7'], [180, 'Master', '#FF2525'],
  [365, 'Legendary', '#FFD700'], [730, 'Immortal', '#00E5FF'],
];

for (const [days, name, ratio, caption] of [
  [0, 'Inactive', 0, '1 day to Initiated'],
  [1, 'Initiated', 0, '6 days to Consistent'],
  [6, 'Initiated', 5/6, '1 day to Consistent'],
  [7, 'Consistent', 0, '23 days to Dedicated'],
  [29, 'Consistent', 22/23, '1 day to Dedicated'],
  [30, 'Dedicated', 0, '60 days to Elite'],
  [42, 'Dedicated', 12/60, '48 days to Elite'],
  [89, 'Dedicated', 59/60, '1 day to Elite'],
  [90, 'Elite', 0, '90 days to Master'],
  [179, 'Elite', 89/90, '1 day to Master'],
  [180, 'Master', 0, '185 days to Legendary'],
  [364, 'Master', 184/185, '1 day to Legendary'],
  [365, 'Legendary', 0, '365 days to Immortal'],
  [729, 'Legendary', 364/365, '1 day to Immortal'],
  [730, 'Immortal', 1, 'Highest tier reached'],
  [1000, 'Immortal', 1, 'Highest tier reached'],
]) {
  test(`${days} day${days === 1 ? '' : 's'} · ${name} · ${caption}`, () => {
    const result = progression(days);
    assert.deepEqual([result.tier.name, result.ratio, result.caption], [name, ratio, caption]);
  });
}

test('frozen thresholds, exhaustive progression from 0 through 10,000 and largest safe count', () => {
  assert.ok(Object.isFrozen(tiers) && tiers.every(Object.isFrozen));
  let previous;
  for (let days = 0; days <= 10_000; days++) {
    const index = thresholds.filter(([min]) => min <= days).length - 1;
    const [min, name, color] = thresholds[index];
    const [limit, target] = thresholds[index + 1] || [];
    const p = progression(days);
    assert.deepEqual(p.tier, { min, name, color });
    assert.equal(p.days, days);
    assert.equal(p.remaining, limit ? limit - days : 0);
    assert.equal(p.next?.name, target);
    assert.equal(p.ratio, limit ? (days - min) / (limit - min) : 1);
    assert.equal(p.ratio === 1, days >= 730);
    assert.equal(p.caption, limit
      ? `${p.remaining} day${p.remaining === 1 ? '' : 's'} to ${target}` : 'Highest tier reached');
    if (limit && days !== min) {
      assert.equal(p.remaining, previous.remaining - 1);
      assert.ok(p.ratio > previous.ratio);
    }
    previous = p;
  }
  assert.equal(progression(Number.MAX_SAFE_INTEGER).tier.name, 'Immortal');
});

test('no coercion, invalid numbers or unsafe integers', () => {
  for (const value of [null, undefined, false, true, '', ' ', '0', '7', '1e3', '7 days', [], [7],
    {}, { valueOf: () => 7 }, new Number(7), 7n, Symbol(), () => 7, -1, -0.1, 0.5, 29.99,
    Number.MIN_VALUE, NaN, Infinity, -Infinity, 2 ** 53, Number.MAX_VALUE]) {
    assert.throws(() => progression(value), { name: 'RangeError', message: 'INVALID_STREAK' });
  }
});
