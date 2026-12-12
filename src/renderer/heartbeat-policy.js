// @ts-check
// A secondary Codex window can take longer than one host scan to initialize.
// Keep the first window alive while its verified host finishes that work.
export const HEARTBEAT_TIMEOUT_MS = 60_000;
// A silent host is usually busy or the machine just woke up. Only a long silence
// means the host is gone; until then decorations and drafts stay in place.
export const HOST_LOST_MS = 10 * 60_000;

/**
 * @param {number} now
 * @param {number} lastHeartbeat
 */
export function heartbeatExpired(now, lastHeartbeat) {
  return now - lastHeartbeat > HEARTBEAT_TIMEOUT_MS;
}

/**
 * "alive" | "silent" (pause motion, keep everything) | "lost" (dispose).
 * @param {number} now
 * @param {number} lastHeartbeat
 * @returns {"alive" | "silent" | "lost"}
 */
export function heartbeatState(now, lastHeartbeat) {
  const elapsed = now - lastHeartbeat;
  if (elapsed > HOST_LOST_MS) return "lost";
  if (elapsed > HEARTBEAT_TIMEOUT_MS) return "silent";
  return "alive";
}

export const WATCHDOG_INTERVAL_MS = 5000;
// A watchdog tick this late means the page itself was frozen (system sleep, a
// suspended renderer). The host could not have sent heartbeats then either.
const SUSPENSION_GAP_MS = 30_000;

/**
 * Moves the last heartbeat forward by the time the page was suspended, so a
 * long sleep reads as a short silence instead of a lost host.
 * @param {number} lastHeartbeat
 * @param {number} lastTick
 * @param {number} now
 * @param {number} [interval]
 */
export function discountSuspension(lastHeartbeat, lastTick, now, interval = WATCHDOG_INTERVAL_MS) {
  const gap = now - lastTick;
  return gap > SUSPENSION_GAP_MS ? lastHeartbeat + gap - interval : lastHeartbeat;
}
