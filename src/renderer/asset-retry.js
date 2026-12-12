// @ts-check
/**
 * Backoff for a failed asset load: 5s, 10s, 20s, … capped at 5 minutes.
 * @param {number} attempts
 */
export function assetRetryDelay(attempts) {
  return Math.min(300_000, 5_000 * 2 ** Math.max(0, attempts - 1));
}
