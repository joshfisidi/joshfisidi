import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { limits, StreakError } from './config.mjs';
import { progression } from './tiers.mjs';

const flame = 'M320 13C322 22 312 24 315 31C312 30 311 28 311 26C305 36 312 43 320 43C329 43 335 35 330 26C330 29 328 30 327 30C329 22 324 17 320 13ZM320 29C319 33 315 34 316 38C317 42 323 42 324 38C325 35 322 32 320 29Z';
const format = new Intl.NumberFormat('en-US');
const escape = s => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const days = n => `${format.format(n)} day${n === 1 ? '' : 's'}`;

function metric(id, n, x, color) {
  const center = id === 'current';
  const digits = String(n).length;
  const size = center ? (digits <= 3 ? 34 : digits === 4 ? 26 : 21) : 28;
  const fit = digits > (center ? 5 : 8)
    ? ` textLength="${center ? 76 : 156}" lengthAdjust="spacingAndGlyphs"` : '';
  return `<text id="${id}" x="${x}" y="${center ? 89 : 112}" font-size="${size}" font-weight="700" fill="${color}"${fit}>${format.format(n)}</text>`;
}

export function render({ total, current, longest }) {
  if (![total, current, longest].every(n => Number.isSafeInteger(n) && n >= 0) ||
      current > longest || longest > total || total === 0) throw new StreakError('SVG_INVALID');
  const { tier, ratio, caption, next } = progression(current);
  const { name, color } = tier;
  const width = Math.min(224 * ratio, next ? 223.999 : 224).toFixed(3);
  const fill = ratio === 0 ? '' :
    `\n  <rect id="progress" x="208" y="187" width="${width}" height="6" fill="${color}" clip-path="url(#track)"/>`;
  const fire = current ? `fill="${color}"` : `fill="none" stroke="${color}" stroke-width="1.8"`;
  const desc = `${format.format(total)} lifetime contribution${total === 1 ? '' : 's'}. Current streak of ${days(current)}. ${name} tier. ${caption}. Longest streak of ${days(longest)}.`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="252" viewBox="0 0 640 252" preserveAspectRatio="xMidYMid meet" role="img" aria-labelledby="title desc" data-generator="streak-tiers-v1" data-current="${current}" data-total="${total}" data-longest="${longest}">
  <title id="title">Josh’s GitHub streak · ${escape(name)}</title>
  <desc id="desc">${escape(desc)}</desc>
  <defs>
    <clipPath id="track"><rect x="208" y="187" width="224" height="6" rx="3"/></clipPath>
  </defs>
  <rect id="panel" width="640" height="252" rx="12" fill="#0D1117"/>
  <path id="separators" d="M186 50V192M454 50V192" stroke="#30363D" stroke-width="1"/>
  <circle id="ring" cx="320" cy="77" r="45" stroke-width="4" stroke="${color}" fill="none"/>
  <rect id="knockout" x="304" y="11" width="32" height="34" rx="7" fill="#0D1117"/>
  <path id="flame" d="${flame}" fill-rule="evenodd" stroke-linejoin="round" ${fire}/>
  <g text-anchor="middle" font-family="DIN Alternate, Bahnschrift, Arial, sans-serif" font-size="14" fill="#FFFFFF" style="font-variant-numeric:tabular-nums">
    ${metric('total', total, 93, '#FFFFFF')}
    <text id="total-label" x="93" y="139">Total Contributions</text>
    ${metric('current', current, 320, color)}
    <text id="current-label" x="320" y="148" font-size="18" font-weight="700" fill="${color}">Current Streak</text>
    <text id="tier" x="320" y="171" font-size="15" font-weight="600">${escape(name)}</text>
    <text id="caption" x="320" y="219" fill="#C9D1D9">${escape(caption)}</text>
    ${metric('longest', longest, 547, '#FFFFFF')}
    <text id="longest-label" x="547" y="139">Longest Streak</text>
  </g>
  <rect id="bar" x="208" y="187" width="224" height="6" rx="3" fill="#30363D"/>${fill}
</svg>
`;
}

// Treat the asset as opaque bytes. Rebuild from strictly decimal root fields
// and require a complete matching v1 card, without parsing remote XML.
export function priorCount(bytes) {
  const invalid = () => { throw new StreakError('ASSET_INVALID', 'Unexpected prior streak card'); };
  if (!Buffer.isBuffer(bytes) || bytes.length >= limits.svgBytes) invalid();
  const root = bytes.toString('utf8', 0, 512).split('>')[0];
  const fields = root.match(/ data-generator="streak-tiers-v1" data-current="(\d+)" data-total="(\d+)" data-longest="(\d+)"$/);
  if (!fields) invalid();
  const [current, total, longest] = fields.slice(1).map(Number);
  try {
    if (!bytes.equals(Buffer.from(render({ current, total, longest })))) invalid();
  } catch {
    invalid();
  }
  return current;
}

export function validateSvg(svg, metrics) {
  if (Buffer.byteLength(svg) >= limits.svgBytes || /<!\s*(DOCTYPE|ENTITY)/i.test(svg)) {
    throw new StreakError('SVG_INVALID', 'SVG size or declaration violation');
  }
  const check = fileURLToPath(new URL('./validate.py', import.meta.url));
  const result = spawnSync('python3', ['-I', check], {
    input: JSON.stringify({ svg, metrics, ...progression(metrics.current) }),
    encoding: 'utf8', timeout: 5000, env: { PATH: process.env.PATH },
  });
  if (result.status !== 0) {
    throw new StreakError('SVG_INVALID', result.stdout?.trim() || 'XML validator failed');
  }
}
