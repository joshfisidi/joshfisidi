export const user = 'joshfisidi';
export const repo = user + '/' + user;
export const branch = 'streak-assets';
export const file = 'streak.svg';
export const timezone = 'America/Toronto';
export const provider = 'https://streak-stats.demolab.com/';
export const limits = Object.freeze({
  jsonBytes: 64 * 1024, svgBytes: 20 * 1024, timeoutMs: 10_000,
  retryMs: Object.freeze([2000, 6000]), maxRetryMs: 30_000, confirmMs: 60_000,
});

export class StreakError extends Error {
  constructor(code, message = code) {
    super(message);
    this.code = code;
  }
}
