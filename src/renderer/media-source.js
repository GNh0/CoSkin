// @ts-check
import { throwIfAborted } from "./file-transfer.js";
import { MEDIA_LIMITS, isVideoMime } from "../core/media-limits.js";
import { decodeMedia, decodeVideoURL, disposeMedia } from "./media.js";
/** @typedef {import("./file-transfer.js").HostRequester} HostRequester */
/**
 * A requester that may remember that its window's media proxy is unavailable.
 * @typedef {HostRequester & { proxyUnavailable?: boolean }} MediaRequester
 */
/**
 * A host `asset-open` reply: a short-lived loopback (or proxied https) media URL.
 * @typedef {{
 *   available?: boolean, token: string, url: string, mime: string, length: number,
 *   proxyUrl?: string, proxied?: boolean, proxyUnavailable?: boolean,
 *   verificationCacheHit?: boolean, verificationMs?: number, verificationBytes?: number,
 * }} AssetSource
 */
/** @type {WeakSet<object>} */
const releasedSources = new WeakSet();
// Preserve the application's CSP. A constrained renderer uses its Blob transfer path.
export const canUseNativeAssetURLs = () => !globalThis.document?.querySelectorAll?.('meta[http-equiv="Content-Security-Policy" i]')?.length;

/**
 * @param {HostRequester} controller
 * @param {AssetSource | null | undefined} source
 */
export async function releaseAssetSource(controller, source) {
  if (!source?.token || typeof source !== "object" || releasedSources.has(source)) return;
  releasedSources.add(source);
  await controller.request("asset-media-release", { token: source.token }).catch(() => {});
}

/** Every CSP <meta> must let media load from https: for the proxied alias to work. */
/** @param {ArrayLike<any> & { every: Array<any>["every"] }} policies CSP <meta> elements or { content } records */
export function cspAllowsHttpsMedia(policies) {
  return policies.length > 0 && policies.every((meta) => {
    const directives = new Map(
      String(meta.content ?? meta.getAttribute?.("content") ?? "").split(";")
        .map((part) => part.trim().split(/\s+/))
        .filter((tokens) => tokens[0])
        .map(([name, ...values]) => [name.toLowerCase(), values]),
    );
    const sources = directives.get("media-src") ?? directives.get("default-src");
    return !sources || sources.some((value) => value === "https:" || value === "*");
  });
}
export const MEDIA_PROXY_PREFIX = "https://coskin-media.invalid/media/";
/** The https alias the main-process bridge maps onto the loopback URL; CSP media-src allows https:. */
/** @param {Partial<AssetSource> | null | undefined} source */
export function proxiedVideoURL(source) {
  return typeof source?.proxyUrl === "string" && isVideoMime(/** @type {string} */ (source.mime)) &&
    source.proxyUrl === MEDIA_PROXY_PREFIX + source.token ? source.proxyUrl : null;
}

// The URL is a short-lived capability on CoSkin's own loopback server.
/**
 * @param {MediaRequester} controller
 * @param {string} hash
 * @param {AbortSignal | undefined} signal
 * @param {Record<string, unknown> | null | undefined} diagnostics filled with how the source was opened
 * @param {{ video?: boolean }} [options]
 * @returns {Promise<AssetSource | null>}
 */
export async function openAssetSource(controller, hash, signal, diagnostics, { video } = {}) {
  throwIfAborted(signal);
  const constrained = !canUseNativeAssetURLs();
  // Inside Codex only video can use the proxy; a known image goes straight to
  // the transfer path instead of opening a source only to release it again.
  if (constrained && video === false) {
    if (diagnostics) Object.assign(diagnostics, { source: "blob", fallbackReason: "csp" });
    return null;
  }
  if (constrained && !cspAllowsHttpsMedia([...globalThis.document.querySelectorAll('meta[http-equiv="Content-Security-Policy" i]')])) {
    if (diagnostics) Object.assign(diagnostics, { source: "blob", fallbackReason: "csp" });
    return null;
  }
  // The host reported that this window's media proxy is off (its debugger could
  // not intercept requests): use the transfer path without asking again.
  if (constrained && controller.proxyUnavailable === true) {
    if (diagnostics) Object.assign(diagnostics, { source: "blob", fallbackReason: "proxy-unavailable" });
    return null;
  }
  /** @type {AssetSource | undefined} */
  let source;
  try {
    source = await controller.request("asset-open", { hash });
    if (source?.available === false) { if (diagnostics) Object.assign(diagnostics, { source: "blob", fallbackReason: "no-host" }); throwIfAborted(signal); return null; }
    const url = new URL(/** @type {string} */ (source?.url)); // A missing URL throws into the fallback.
    if (source?.available !== true || !/^[a-f0-9]{64}$/.test(source.token) ||
        url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port ||
        url.username || url.password || url.search || url.hash || url.pathname !== "/media/" + source.token ||
        !["video/mp4", "video/webm", "image/png", "image/jpeg", "image/gif"].includes(source.mime) ||
        !Number.isSafeInteger(source.length) || source.length < 1 ||
        source.length > (isVideoMime(source.mime) ? MEDIA_LIMITS.videoBytes : MEDIA_LIMITS.bytes))
      throw Error("미디어 직접 연결 계약 오류");
    throwIfAborted(signal);
    if (constrained) {
      const proxied = proxiedVideoURL(source);
      if (!proxied) {
        const unavailable = source.proxyUnavailable === true;
        if (unavailable) controller.proxyUnavailable = true;
        await releaseAssetSource(controller, source);
        if (diagnostics) Object.assign(diagnostics, { source: "blob", fallbackReason: unavailable ? "proxy-unavailable" : "csp" });
        return null;
      }
      source = { ...source, url: proxied, proxied: true };
    }
    if (diagnostics) Object.assign(diagnostics, { source: constrained ? "proxy" : "direct", verificationCacheHit: source.verificationCacheHit, verificationMs: source.verificationMs, verificationBytes: source.verificationBytes });
    return source;
  } catch (error) {
    await releaseAssetSource(controller, source);
    throwIfAborted(signal);
    if (/** @type {any} */ (error)?.name === "AbortError") throw error;
    if (source?.available === true) throw error;
    if (diagnostics) Object.assign(diagnostics, { source: "blob", fallbackReason: "register-failure" });
    return null; // An older host keeps its bounded transfer path.
  }
}

/**
 * @param {Pick<AssetSource, "url" | "mime" | "length">} source
 * @param {AbortSignal} [signal]
 */
export async function fetchAssetSource(source, signal) {
  throwIfAborted(signal);
  const response = await globalThis.fetch(source.url, { cache: "no-store", credentials: "omit", signal });
  if (!response.ok || response.headers.get("content-type")?.split(";")[0] !== source.mime)
    throw Error("미디어 직접 읽기 실패");
  const blob = await response.blob();
  throwIfAborted(signal);
  if (blob.size !== source.length) throw Error("미디어 직접 읽기 크기 오류");
  return blob;
}

/**
 * @param {HostRequester} controller
 * @param {AssetSource} source
 * @param {AbortSignal} [signal]
 * @param {ImageBitmap | null} [poster]
 */
export async function decodeAssetSource(controller, source, signal, poster) {
  /** @type {import("./media.js").DecodedMedia | undefined} */
  let media;
  try {
    if (isVideoMime(source.mime)) {
      const ownedPoster = poster; poster = null;
      media = await decodeVideoURL(source.url, source.mime, ownedPoster, { signal });
    } else media = await decodeMedia(await fetchAssetSource(source, signal), source.mime, null, { signal });
    if (isVideoMime(source.mime)) {
      media.sourceBytes = source.length;
      media.releaseSource = () => releaseAssetSource(controller, source);
    } else await releaseAssetSource(controller, source);
    throwIfAborted(signal);
    return media;
  } catch (error) {
    if (media) disposeMedia(media);
    else poster?.close();
    await releaseAssetSource(controller, source);
    throw error;
  }
}
