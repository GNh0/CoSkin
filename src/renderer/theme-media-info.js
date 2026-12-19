// @ts-check
import { h } from "./components.js";
import { appearanceText } from "./appearance-messages.js";
import { ResourceQueue } from "./resource-queue.js";

/** @typedef {{ kind?: string, durationSeconds?: number }} BackgroundMediaInfo */
/** @typedef {{ owners: Set<AbortSignal>, promise: Promise<BackgroundMediaInfo> }} PendingInfo */
/** @param {unknown} seconds */
export function formatMediaDuration(seconds) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return null;
  const value = Math.max(1, Math.round(seconds));
  /** @param {number} v */
  const pad = (v) => String(v).padStart(2, "0");
  return value >= 3600
    ? `${Math.floor(value / 3600)}:${pad(Math.floor(value / 60) % 60)}:${pad(value % 60)}`
    : `${Math.floor(value / 60)}:${pad(value % 60)}`;
}
/** @param {BackgroundMediaInfo | null | undefined} info */
export function backgroundMediaLabel(info) {
  const kind = /** @type {"image" | "animated" | "video" | "none" | "unknown"} */ (
    ["image", "animated", "video", "none"].includes(/** @type {string} */ (info?.kind))
      ? info?.kind
      : "unknown"
  );
  return (
    appearanceText(kind) +
    (kind === "video"
      ? " · " +
        (formatMediaDuration(info?.durationSeconds) ??
          appearanceText("durationUnknown"))
      : "")
  );
}

// Only visible badges read container headers. This queue never downloads or decodes a video.
export class BackgroundInfoCache {
  /** @param {import("./file-transfer.js").LibraryRequester} controller */
  constructor(controller) {
    this.controller = controller;
    /** @type {Map<string, BackgroundMediaInfo>} */
    this.cache = new Map();
    /** @type {Map<string, PendingInfo>} */
    this.pending = new Map();
    this.queue = new ResourceQueue(2);
  }
  /**
   * @param {unknown} id theme id (sent to the host as-is)
   * @param {unknown} revision
   * @param {unknown} profile
   * @param {AbortSignal} signal
   * @returns {Promise<BackgroundMediaInfo>}
   */
  read(id, revision, profile, signal) {
    if (signal.aborted) return Promise.reject(signal.reason);
    const key = JSON.stringify([this.controller.summary?.themes[String(id)]?.key, id, revision, profile]);
    if (this.cache.has(key))
      return Promise.resolve(/** @type {BackgroundMediaInfo} */ (this.cache.get(key)));
    let job = this.pending.get(key);
    if (!job) {
      job = /** @type {PendingInfo} */ ({ owners: new Set() }); // promise is set next
      this.pending.set(key, job);
      // Start after the first owner has subscribed, including cache hits on the same page.
      job.promise = Promise.resolve()
        .then(() =>
          this.queue.run(async () => {
            if (![.../** @type {PendingInfo} */ (job).owners].some((owner) => !owner.aborted))
              throw new DOMException("Badge removed", "AbortError");
            const result = await this.controller.request(
              "background-media-info",
              { id, revision, ...(profile ? { profile } : {}) },
            );
            this.cache.set(key, result);
            while (this.cache.size > 256)
              this.cache.delete(/** @type {string} */ (this.cache.keys().next().value));
            return result;
          }),
        )
        .finally(() => {
          if (this.pending.get(key) === job) this.pending.delete(key);
        });
      job.promise.catch(() => {});
    }
    job.owners.add(signal);
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        job.owners.delete(signal);
        signal.removeEventListener("abort", abort);
      };
      const abort = () => {
        cleanup();
        reject(signal.reason);
      };
      signal.addEventListener("abort", abort, { once: true });
      job.promise.then(
        (value) => {
          cleanup();
          signal.aborted ? reject(signal.reason) : resolve(value);
        },
        (error) => {
          cleanup();
          reject(error);
        },
      );
    });
  }
  dispose() {
    this.queue.dispose();
    this.cache.clear();
  }
}
/**
 * @param {{
 *   c: import("./file-transfer.js").LibraryRequester & { backgroundInfo?: { dispose(): void } },
 *   pageResources: (() => void)[],
 * }} panel
 * @param {unknown} id
 * @param {unknown} revision
 * @param {unknown} [profile]
 */
export function mediaBadge(panel, id, revision, profile) {
  const badge = h("span", {
    class: "background-media-badge",
    hidden: "",
    "aria-live": "polite",
  });
  const owner = new AbortController();
  let requested = false;
  const load = () => {
    if (owner.signal.aborted || requested) return;
    requested = true;
    panel.c.backgroundInfo ??= new BackgroundInfoCache(panel.c);
    /** @type {BackgroundInfoCache} */ (panel.c.backgroundInfo)
      .read(id, revision, profile, owner.signal)
      .then((info) => {
        if (!owner.signal.aborted && badge.isConnected) {
          badge.setAttribute("data-kind", info.kind ?? "unknown");
          badge.textContent = backgroundMediaLabel(info);
          badge.hidden = false;
        }
      })
      .catch(() => {
        if (!owner.signal.aborted && badge.isConnected) {
          badge.textContent = appearanceText("unknown");
          badge.hidden = false;
        }
      });
  };
  // The preview owns visibility observation; a badge never adds another observer.
  panel.pageResources.push(() => owner.abort());
  return { element: badge, load };
}
