// @ts-check
import { mediaMemoryBytes, mediaCacheBudget, mediaCacheLimits } from "../core/media-budget.js";
import { ResourceQueue } from "./resource-queue.js";
import { downloadBytes, downloadBlob, throwIfAborted } from "./file-transfer.js";
import { isVideoMime } from "../core/media-limits.js";
import { decodeMedia, disposeMedia } from "./media.js";
import { openAssetSource, decodeAssetSource, releaseAssetSource } from "./media-source.js";
import { readPoster, storePosterLater } from "./poster-cache.js";

/** @typedef {import("./media.js").DecodedMedia} DecodedMedia */
/**
 * One recent asset load, reported in diagnostics. openAssetSource adds its source fields.
 * @typedef {{
 *   startedAt: number, preview: boolean, state: string,
 *   queueMs?: number, posterMs?: number, cachedPoster?: boolean, firstImageMs?: number,
 *   sourceMs?: number, bytes?: number, transferMs?: number, totalMs?: number,
 *   [field: string]: unknown,
 * }} MediaLoadMetric
 */
/**
 * @typedef {{
 *   request: (op: string, data?: object) => Promise<any>,
 *   activeMedia: () => Set<DecodedMedia>,
 *   isPreview: () => unknown,
 *   onReady: (hash: string) => void,
 *   cache?: Map<string, DecodedMedia>,
 *   pending?: Map<string, Promise<DecodedMedia>>,
 *   queue?: ResourceQueue,
 *   abort?: AbortController,
 *   metrics?: MediaLoadMetric[],
 * }} MediaRepositoryOptions
 */
export class MediaRepository {
  /** @param {MediaRepositoryOptions} options */
  constructor({ request, activeMedia, isPreview, onReady, cache = new Map(), pending = new Map(), queue, abort, metrics = [] }) {
    this.request = request; this.activeMedia = activeMedia; this.isPreview = isPreview; this.onReady = onReady;
    this.assetCache = cache; this.assetPending = pending; this.assetQueue = queue || new ResourceQueue(2);
    this.assetAbort = abort; this.mediaLoadMetrics = metrics;
    /** @type {WeakMap<DecodedMedia, number>} */
    this.usedAt = new WeakMap();
    /** @type {Map<string, boolean> | undefined} Whether each known hash is a video. */
    this.assetKinds; // Declaration only: created on first use.
    /** Set when the host reports that this window's media proxy is off; video then uses the transfer path. */
    this.proxyUnavailable = false;
  }
  /** @param {DecodedMedia} media */
  mediaBytes(media) {
    return mediaMemoryBytes(media);
  }
  /** @param {string} hash */
  get(hash) {
    const media = this.assetCache.get(hash);
    if (media) { this.usedAt.set(media, Date.now()); this.assetCache.delete(hash); this.assetCache.set(hash, media); }
    return media;
  }
  /**
   * @param {string} hash
   * @param {DecodedMedia} media
   */
  storeMedia(hash, media) {
    const existing = this.get(hash);
    if (existing) { if (existing !== media) disposeMedia(media); return existing; }
    const active = this.activeMedia();
    const budget = mediaCacheBudget(media, active);
    let bytes = this.mediaBytes(media);
    for (const cached of this.assetCache.values())
      bytes += this.mediaBytes(cached);
    for (const [key, cached] of this.assetCache) {
      if (bytes <= budget && this.assetCache.size < mediaCacheLimits.assets)
        break;
      if (active.has(cached)) continue;
      this.assetCache.delete(key);
      bytes -= this.mediaBytes(cached);
      disposeMedia(cached);
    }
    if (bytes > budget || this.assetCache.size >= mediaCacheLimits.assets) {
      disposeMedia(media);
      throw Error(
        "움직이는 이미지와 이미지의 메모리 예산을 초과했습니다. 이미지 크기나 프레임 수를 줄여 주세요.",
      );
    }
    this.assetCache.set(hash, media);
    this.usedAt.set(media, Date.now());
    return media;
  }
  /**
   * @param {string} hash
   * @param {unknown} mime
   */
  rememberAssetKind(hash, mime) {
    if (typeof mime !== "string") return;
    this.assetKinds ??= new Map();
    if (this.assetKinds.size >= 4096) this.assetKinds.clear();
    this.assetKinds.set(hash, isVideoMime(mime));
  }
  /**
   * @param {string} hash
   * @returns {Promise<DecodedMedia>}
   */
  async loadMedia(hash) {
    this.assetQueue ??= new ResourceQueue(2);
    this.assetAbort ??= new AbortController();
    if (this.disposed) throw Error("연결이 종료되었습니다.");
    const signal = this.assetAbort.signal;
    const cached = this.get(hash);
    if (cached) {
      this.assetCache.delete(hash);
      this.assetCache.set(hash, cached);
      return cached;
    }
    if (this.assetPending.has(hash)) return /** @type {Promise<DecodedMedia>} */ (this.assetPending.get(hash));
    const started = performance.now();
    /** @type {MediaLoadMetric} */
    const metric = {
      startedAt: Date.now(),
      preview: !!this.isPreview(),
      state: "queued",
    };
    this.mediaLoadMetrics ??= [];
    this.mediaLoadMetrics.push(metric);
    if (this.mediaLoadMetrics.length > 10) this.mediaLoadMetrics.shift();
    const elapsed = () => Math.round(performance.now() - started);
    const pending = this.assetQueue
      .run(async () => {
        metric.queueMs = elapsed();
        metric.state = "poster";
        /** @type {import("./media-source.js").AssetSource | null | undefined} */
        let source;
        /** @type {DecodedMedia | undefined} */
        let media;
        /** @type {ImageBitmap | null | undefined} */
        let poster;
        try {
          throwIfAborted(signal);
          poster = await readPoster(this, hash, signal);
          metric.posterMs = elapsed();
          metric.cachedPoster = !!poster;
          if (poster && this.isPreview() && !this.disposed) {
            const image = await createImageBitmap(poster);
            if (this.disposed || signal.aborted) {
              image.close();
              throw Error("연결이 종료되었습니다.");
            }
            this.storeMedia("poster:" + hash, {
              mime: "image/png",
              width: image.width,
              height: image.height,
              frames: [{ image, delay: 0 }],
            });
            this.onReady(hash);
            metric.firstImageMs = elapsed();
          }
          metric.state = "transfer";
          // Inside Codex only video can use the media proxy. Whether a hash is a
          // video is known from its poster or from an earlier load, so a known
          // image skips straight to the transfer path.
          source = await openAssetSource(this, hash, signal, metric, {
            video: poster ? true : this.assetKinds?.get(hash),
          });
          if (source) this.rememberAssetKind(hash, source.mime);
          const hadPoster = !!poster;
          if (source) {
            metric.sourceMs = elapsed();
            metric.bytes = source.length;
            if (!isVideoMime(source.mime)) {
              poster?.close();
              poster = null;
            }
            const ownedPoster = poster;
            poster = null;
            try {
              media = await decodeAssetSource(
                this,
                source,
                signal,
                ownedPoster,
              );
            } catch (error) {
              // A window whose bridge could not enable the proxy still has the
              // bounded transfer path; anything else is a real failure.
              if (!source.proxied || /** @type {any} */ (error)?.name === "AbortError" || this.disposed) throw error;
              source = null;
              Object.assign(metric, { source: "blob", fallbackReason: "proxy-failure" });
            }
          }
          if (!media) {
            const transfer = await this.request("asset-read", { hash, largeChunks: true });
            this.rememberAssetKind(hash, transfer.mime);
            metric.sourceMs ??= elapsed();
            metric.bytes = transfer.length;
            if (!isVideoMime(transfer.mime)) {
              poster?.close();
              poster = null;
            }
            const data = await (
              isVideoMime(transfer.mime) ? downloadBlob : downloadBytes
            )(this, transfer, signal);
            metric.transferMs = elapsed();
            metric.state = "decode";
            const ownedPoster = poster;
            poster = null;
            media = await decodeMedia(data, transfer.mime, ownedPoster, { signal });
          }
          if (this.disposed) throw Error("연결이 종료되었습니다.");
          throwIfAborted(signal);
          const result = this.storeMedia(hash, media);
          metric.totalMs = elapsed();
          metric.firstImageMs ??= metric.totalMs;
          metric.state = "ready";
          media.loadMetric = metric;
          if (isVideoMime(media.mime) && !hadPoster)
            storePosterLater(
              this,
              hash,
              media.frames[0].image,
              signal,
            );
          return result;
        } catch (error) {
          metric.totalMs = elapsed();
          metric.state = "failed";
          poster?.close();
          if (media) disposeMedia(media);
          else await releaseAssetSource(this, source);
          throw error;
        }
      })
      .finally(() => { if (this.assetPending.get(hash) === pending) this.assetPending.delete(hash); });
    this.assetPending.set(hash, pending);
    return pending;
  }
  releaseUnusedMedia() {
    const active = this.activeMedia();
    const now = Date.now();
    const candidates = [...this.assetCache.values()].filter((media) => !active.has(media) && media.videoUrl && now - (this.usedAt.get(media) || 0) < 30_000);
    const warm = candidates.sort((left, right) => /** @type {number} */ (this.usedAt.get(right)) - /** @type {number} */ (this.usedAt.get(left)))[0];
    const activeBytes = [...active].reduce((sum, media) => sum + this.mediaBytes(media), 0);
    const keepWarm = warm && activeBytes + this.mediaBytes(warm) <= mediaCacheBudget(warm, active) ? warm : null;
    let unusedBytes = 0;
    for (const cached of this.assetCache.values())
      if (!active.has(cached) && cached !== keepWarm) unusedBytes += this.mediaBytes(cached);
    for (const [hash, media] of this.assetCache) {
      if (unusedBytes <= 8 * 1024 * 1024) break;
      if (active.has(media) || media === keepWarm) continue;
      this.assetCache.delete(hash);
      unusedBytes -= this.mediaBytes(media);
      disposeMedia(media);
    }
    clearTimeout(this.idleTimer);
    if (keepWarm) {
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      this.idleTimer = setTimeout(() => this.releaseUnusedMedia(), Math.max(1, 30_001 - now + /** @type {number} */ (this.usedAt.get(keepWarm))));
      /** @type {{ unref?: () => void }} */ (/** @type {unknown} */ (this.idleTimer)).unref?.(); // Node test timers
    }
  }
  /** @param {unknown} id */
  resetBackend(id) {
    if (this.backendId === id) return false;
    const changed = this.backendId != null;
    /** @type {unknown} */
    this.backendId = id;
    this.proxyUnavailable = false;
    if (!changed) return false;
    this.assetAbort?.abort();
    this.assetQueue.dispose(Error("미디어 연결이 갱신되었습니다."));
    this.assetAbort = new AbortController();
    this.assetQueue = new ResourceQueue(2);
    this.assetPending.clear();
    for (const [hash, media] of this.assetCache)
      if (media.releaseSource) { this.assetCache.delete(hash); disposeMedia(media); }
    return true;
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.idleTimer);
    this.assetAbort?.abort();
    this.assetQueue.dispose(Error("연결이 종료되었습니다."));
    for (const media of this.assetCache.values()) disposeMedia(media);
    this.assetCache.clear();
  }
}
