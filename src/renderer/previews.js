// @ts-check
import { drawPreviewScene } from "./preview-scene.js";
import { applicationLocale } from "./locale.js";
import { throwIfAborted } from "./file-transfer.js";
import { t } from "./messages.js";

// Completed PNGs and pending work have separate bounds. A gallery page has
// at most 96 entries; disappearing containers relinquish their pending work.
export const previewLimits = Object.freeze({ cache: 48, pending: 96 });
/** @typedef {import("./file-transfer.js").LibraryRequester} HostRequester */
/**
 * One preview render, shared by every caller that wants the same key.
 * @typedef {object} PreviewJob
 * @property {string} key
 * @property {HostRequester} controller
 * @property {string} id
 * @property {number} revision
 * @property {number} width
 * @property {AbortController} abort
 * @property {Set<object>} owners
 * @property {Promise<string>} promise
 * @property {(url: string) => void} resolve
 * @property {(reason?: unknown) => void} reject
 * @property {string} [url]
 * @property {string[]} [palette]
 * @property {boolean} [keepAlive]
 * @property {boolean} [finished]
 * @property {boolean} [cancelled]
 */
/** @type {Map<string, PreviewJob>} */
const cache = new Map();
/** @type {Map<string, PreviewJob>} */
const jobs = new Map();
/** @type {PreviewJob[]} */
const queue = [];
/** @type {PreviewJob | null} */
let current = null;

/** @param {PreviewJob} job */
function cancel(job) {
  if (job.finished || job.cancelled) return;
  job.cancelled = true;
  job.abort.abort();
  if (jobs.get(job.key) === job) jobs.delete(job.key);
  const at = queue.indexOf(job);
  if (at >= 0) queue.splice(at, 1);
  job.reject(job.abort.signal.reason);
}

/**
 * @param {PreviewJob} job
 * @param {AbortSignal | undefined} signal
 * @returns {Promise<string>}
 */
function subscribe(job, signal) {
  if (!signal) {
    job.keepAlive = true;
    return job.promise;
  }
  if (signal.aborted) return Promise.reject(signal.reason);
  const owner = {};
  job.owners.add(owner);
  return new Promise((resolve, reject) => {
    const release = () => {
      job.owners.delete(owner);
      signal.removeEventListener("abort", abort);
    };
    const abort = () => {
      release();
      reject(signal.reason);
      if (!job.keepAlive && !job.owners.size) cancel(job);
    };
    signal.addEventListener("abort", abort, { once: true });
    job.promise.then(
      url => {
        release();
        signal.aborted ? reject(signal.reason) : resolve(url);
      },
      error => {
        release();
        reject(error);
      }
    );
  });
}

async function startNext() {
  if (current || !queue.length) return;
  const job = /** @type {PreviewJob} */ (queue.shift());
  current = job;
  const signal = job.abort.signal;
  /** @type {string | undefined} */
  let url;
  let retained = false;
  try {
    throwIfAborted(signal);
    const doc = await job.controller.request("read", {
      id: job.id,
      revision: job.revision,
    });
    throwIfAborted(signal);
    const canvas = document.createElement("canvas");
    canvas.width = job.width;
    canvas.height = job.width * 0.625;
    const context = /** @type {CanvasRenderingContext2D} */ (canvas.getContext("2d"));
    context.scale(job.width / 640, job.width / 640);
    /** @type {Blob | null} */
    let blob;
    try {
      job.palette = await drawPreviewScene(context, job.controller, doc, signal);
      throwIfAborted(signal);
      blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
    } finally {
      canvas.width = canvas.height = 0;
    }
    throwIfAborted(signal);
    if (!blob) throw Error(t("previewFailed"));
    url = URL.createObjectURL(blob);
    throwIfAborted(signal);
    job.url = url;
    cache.set(job.key, job);
    retained = true;
    trimPreviews(previewLimits.cache);
    job.resolve(url);
  } catch (error) {
    job.reject(error);
  } finally {
    if (url && !retained) URL.revokeObjectURL(url);
    job.finished = true;
    if (jobs.get(job.key) === job) jobs.delete(job.key);
    current = null;
    queueMicrotask(startNext);
  }
}

/**
 * @param {HostRequester} controller @param {string} id @param {number} revision @param {number} width
 */
function previewKey(controller, id, revision, width) {
  // A removed theme can be imported with the same public id and revision 1.
  return JSON.stringify([controller.summary?.themes[id]?.key, id, revision, width, applicationLocale(document, navigator)]);
}

/**
 * Synthetic previews never read or capture the current chat DOM.
 * @param {HostRequester} controller
 * @param {string} id
 * @param {number} revision
 * @param {number} [width]
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<string>}
 */
export function previewUrl(controller, id, revision, width = 640, { signal } = {}) {
  if (signal?.aborted) return Promise.reject(signal.reason);
  const key = previewKey(controller, id, revision, width);
  if (cache.has(key)) {
    const job = /** @type {PreviewJob} */ (cache.get(key));
    cache.delete(key);
    cache.set(key, job);
    return subscribe(job, signal);
  }
  if (jobs.has(key)) return subscribe(/** @type {PreviewJob} */ (jobs.get(key)), signal);
  const job = /** @type {PreviewJob} */ ({
    key,
    controller,
    id,
    revision,
    width,
    abort: new AbortController(),
    owners: new Set(),
  });
  job.promise = new Promise((resolve, reject) => {
    job.resolve = resolve;
    job.reject = reject;
  });
  // Queue eviction also serves direct callers; do not leave an unhandled
  // rejection when such a caller abandons an evicted preview promise.
  job.promise.catch(() => {});
  jobs.set(key, job);
  queue.push(job);
  const promise = subscribe(job, signal);
  while (jobs.size > previewLimits.pending) cancel(queue[0]);
  queueMicrotask(startNext);
  return promise;
}

/**
 * @param {{ c: HostRequester, pageResources: (() => void)[] }} panel
 * @param {HTMLElement} container
 * @param {string} id
 * @param {number} revision
 * @param {number} [width]
 * @param {{ onVisible?: () => void, swatches?: HTMLElement }} [options]
 */
export function mountPreview(panel, container, id, revision, width = 640, { onVisible, swatches } = {}) {
  const owner = new AbortController();
  const observer = new IntersectionObserver(entries => {
    if (owner.signal.aborted || !entries.some(entry => entry.isIntersecting)) return;
    observer.disconnect();
    onVisible?.();
    previewUrl(panel.c, id, revision, width, { signal: owner.signal })
      .then(url => {
        if (owner.signal.aborted || !container.isConnected) return;
        const image = document.createElement("img");
        image.src = url;
        image.alt = t("previewAlt");
        image.style.cssText = "width:100%;height:100%;object-fit:contain;border-radius:8px";
        container.replaceChildren(image);
        if (swatches) {
          const palette = cache.get(previewKey(panel.c, id, revision, width))?.palette ?? [];
          for (const color of palette) {
            const dot = document.createElement("i");
            dot.style.backgroundColor = color;
            swatches.append(dot);
          }
        }
      })
      .catch(error => {
        if (!owner.signal.aborted && error.name !== "AbortError" && container.isConnected)
          container.textContent = error.message;
      });
  });
  observer.observe(container);
  panel.pageResources.push(() => {
    owner.abort();
    observer.disconnect();
  });
}
/** @param {number} keep */
export function trimPreviews(keep) {
  while (cache.size > keep && cache.size) {
    const key = /** @type {string} */ (cache.keys().next().value);
    const url = cache.get(key)?.url;
    if (url) URL.revokeObjectURL(url);
    cache.delete(key);
  }
}
export function disposePreviews() {
  for (const job of [...jobs.values()]) cancel(job);
  trimPreviews(0);
}
