export const tiers = Object.freeze([
  [0,   'Inactive',   '#808080'],
  [1,   'Initiated',  '#FFFFFF'],
  [7,   'Consistent', '#22C55E'],
  [30,  'Dedicated',  '#3B82F6'],
  [90,  'Elite',      '#A855F7'],
  [180, 'Master',     '#FF2525'],
  [365, 'Legendary',  '#FFD700'],
  [730, 'Immortal',   '#00E5FF'],
].map(([min, name, color]) => Object.freeze({ min, name, color })));

export function progression(days) {
  if (!Number.isSafeInteger(days) || days < 0) throw new RangeError('INVALID_STREAK');
  const index = tiers.findLastIndex(t => days >= t.min);
  const tier = tiers[index];
  const next = tiers[index + 1] ?? null;
  const remaining = next ? next.min - days : 0;
  const ratio = next ? (days - tier.min) / (next.min - tier.min) : 1;
  const caption = next
    ? `${remaining} day${remaining === 1 ? '' : 's'} to ${next.name}`
    : 'Highest tier reached';
  return { days, tier, next, remaining, ratio, caption };
}
