import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { progression, tiers } from '../tiers.mjs';
import { priorCount, render, validateSvg } from '../render.mjs';

const counts = current => ({ current, total: Math.max(8421, current), longest: Math.max(127, current) });
for (const current of [0, 1, 7, 30, 42, 90, 180, 365, 729, 730, 1000]) {
  test(`${current}-day snapshot, XML checks and root metadata`, () => {
    const expected = readFileSync(new URL(`fixtures/${current}.svg`, import.meta.url));
    const input = counts(current);
    const svg = render(input);
    assert.deepEqual(Buffer.from(svg), expected);
    assert.equal(priorCount(expected), current);
    validateSvg(svg, input);
    assert.equal(svg, render({ ...input, extra: '<script/>' }));
    assert.doesNotMatch(svg, /<script|href=|foreignObject|@import|animation|Present|NaN|undefined/i);
    if (current === 1) assert.match(svg, /Current streak of 1 day\./);
    if (current === 42) assert.match(svg, /width="44\.800"/);
  });
}

test('every run from 0 to 10,000 renders correct colors, counts, labels and exact bar geometry', () => {
  for (let days = 0; days <= 10000; days++) {
    const { tier, ratio, caption } = progression(days);
    const svg = render(counts(days));
    for (const id of ['flame', 'ring', 'current', 'current-label', ...(ratio ? ['progress'] : [])]) {
      const attr = id === 'ring' || (!days && id === 'flame') ? 'stroke' : 'fill';
      const tag = svg.split(`id="${id}"`)[1].split('>')[0];
      assert.ok(tag.includes(`${attr}="${tier.color}"`), id);
    }
    assert.ok(svg.includes(`>${tier.name}</text>`) && svg.includes(`>${caption}</text>`));
    assert.ok(svg.includes(`>${days.toLocaleString('en-US')}</text>`));
    const width = svg.match(/id="progress"[^>]*width="([\d.]+)"/)?.[1];
    assert.equal(width, ratio === 0 ? undefined : (224 * ratio).toFixed(3));
    assert.equal(width === '224.000', days >= 730);
  }
});

test('large counts fit without truncation, including five digits and safe integer maximum', () => {
  for (const current of [999, 1000, 9999, 10000, 99999, 100000, Number.MAX_SAFE_INTEGER]) {
    const input = { total: current, current, longest: current };
    const svg = render(input);
    validateSvg(svg, input);
    assert.ok(svg.includes('Current streak of ' + current.toLocaleString('en-US') + ' days'));
    assert.equal(svg.includes('textLength="76"'), current > 99999);
    assert.equal(svg.includes('textLength="156"'), current > 99999999);
  }
});

test('all small text and tier colors meet WCAG 4.5:1 on the panel', () => {
  function luminance(hex) {
    const [r, g, b] = hex.slice(1).match(/../g).map(x => parseInt(x, 16) / 255)
      .map(x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  for (const color of [...tiers.map(tier => tier.color), '#C9D1D9']) {
    assert.ok((luminance(color) + 0.05) / (luminance('#0D1117') + 0.05) >= 4.5, color);
  }
});

test('reject incorrect counts, colors, malformed XML, unsafe content, size and geometry', () => {
  const input = counts(42);
  const svg = render(input);
  for (const invalid of [
    svg.slice(0, -12), svg.replace('>42<', '>41<'), svg.replace('>127<', '>0<'),
    svg.replace('8,421</text>', '0</text>'), svg.replace('44.800', '224.000'),
    svg.replace('r="45"', 'r="34"'), svg.replace('stroke="#3B82F6"', 'stroke="#000000"'),
    svg.replace('<defs>', '<script/>'), svg.replace('<defs>', '<image/><defs>'),
    svg.replace('<defs>', '<defs onload="x">'), svg.replace('url(#track)', 'url(https://invalid)'),
    '<!DOCTYPE svg>' + svg, '<!ENTITY test "x">' + svg, svg.padEnd(20 * 1024),
  ]) assert.throws(() => validateSvg(invalid, input), { code: 'SVG_INVALID' });
});

test('validate prior root, count, generator, size and complete card without remote XML parsing', () => {
  const svg = render(counts(42));
  for (const invalid of ['', '<svg/>', svg.replace('streak-tiers-v1', 'other'),
    svg.replace('data-current="42"', 'data-current="-1"'), svg.replace('42"', '42.5"'),
    svg.replace('42"', '9007199254740992"'), svg.replace('42"', '41"'), svg.slice(0, 460),
    svg.padEnd(20 * 1024), svg.replace('</svg>', '<script/></svg>')]) {
    assert.throws(() => priorCount(Buffer.from(invalid)), { code: 'ASSET_INVALID' });
  }
});
