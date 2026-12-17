// @ts-check
import {
  createTimeline,
  advanceTimeline,
  pauseTimeline,
  resumeTimeline,
} from "../core/media-timeline.ts";
import gifWorkerSource from "../../dist/gif-worker.json";
import { MEDIA_LIMITS, isVideoMime } from "../core/media-limits.js";
import { throwIfAborted } from "./file-transfer.js";
/** @typedef {{ image: ImageBitmap, delay: number }} MediaFrame */
/**
 * A decoded image, GIF or video. Videos carry one poster frame and a playable URL.
 * @typedef {{
 *   mime: string,
 *   width: number,
 *   height: number,
 *   frames: MediaFrame[],
 *   loops?: number,
 *   videoUrl?: string,
 *   duration?: number,
 *   encodedBytes?: number,
 *   sourceBytes?: number,
 *   delays?: number[],
 *   disposed?: boolean,
 *   releaseSource?: () => unknown,
 *   loadMetric?: object,
 * }} DecodedMedia
 */
/** @typedef {{ signal?: AbortSignal }} DecodeOptions */
/** @typedef {"contain" | "cover" | "stretch" | "tile" | string} MediaFit */
/** @typedef {{ x: number, y: number }} MediaPosition */
/** @param {DecodedMedia} media */
export function disposeMedia(media) {
  if (media.disposed) return;
  media.disposed = true;
  for (const frame of media.frames) frame.image.close();
  if (media.videoUrl && !media.releaseSource)
    URL.revokeObjectURL(media.videoUrl);
  media.releaseSource?.();
}
export const POSTER_MAX_EDGE = 1920;
/**
 * @param {Blob | Uint8Array<ArrayBuffer> | string} bytes the encoded video, or its URL when `directURL`
 * @param {string} mime
 * @param {ImageBitmap | null} [poster]
 * @param {boolean} [directURL]
 * @param {DecodeOptions} [options]
 * @returns {Promise<DecodedMedia>}
 */
async function decodeVideo(bytes, mime, poster = null, directURL = false, { signal } = {}) {
  throwIfAborted(signal);
  const blob = directURL
    ? null
    : bytes instanceof Blob
      ? bytes
      : new Blob([bytes], { type: mime });
  const videoUrl = directURL
    ? /** @type {string} */ (bytes)
    : URL.createObjectURL(/** @type {Blob} */ (blob));
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  if (directURL) video.crossOrigin = "anonymous";
  video.preload = "auto";
  video.dataset.coskinUi = "";
  Object.assign(video.style, {
    position: "fixed",
    left: "-9999px",
    width: "1px",
    height: "1px",
    opacity: "0",
    pointerEvents: "none",
  });
  document.body.append(video);
  try {
    await new Promise(/** @param {(value?: unknown) => void} resolve */ (resolve, reject) => {
      /** @param {unknown} [error] */
      const finish = (error) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        video.onloadedmetadata = video.onerror = null;
        error ? reject(error) : resolve();
      };
      const timer = setTimeout(
        () => finish(Error("영상 디코딩 시간이 초과되었습니다.")),
        10000,
      );
      const abort = () => finish(signal?.reason);
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) { abort(); return; }
      video.onloadedmetadata = () => finish();
      video.onerror = () => finish(Error("영상을 재생할 수 없습니다."));
      video.src = videoUrl;
      // Chromium defers an unconnected, paused video's first frame in hidden windows.
      video.play().catch(finish);
    });
    if (
      !video.videoWidth ||
      !video.videoHeight ||
      video.videoWidth > MEDIA_LIMITS.dimension ||
      video.videoHeight > MEDIA_LIMITS.dimension ||
      video.videoWidth * video.videoHeight > MEDIA_LIMITS.pixels ||
      !Number.isFinite(video.duration) ||
      video.duration <= 0 ||
      video.duration * 1000 > MEDIA_LIMITS.maxDurationMs
    )
      throw Error("영상 해상도 또는 길이 제한을 초과했습니다.");
    throwIfAborted(signal);
    if (!poster && Number.isFinite(video.readyState) && video.readyState < 2)
      await new Promise(/** @param {(value?: unknown) => void} resolve */ (resolve, reject) => {
        /** @param {unknown} [error] */
        const finish = (error) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", abort);
          video.onloadeddata = video.onerror = null;
          error ? reject(error) : resolve();
        };
        const abort = () => finish(signal?.reason);
        const timer = setTimeout(() => finish(Error("영상 미리보기를 준비하지 못했습니다.")), 10000);
        signal?.addEventListener("abort", abort, { once: true });
        video.onloadeddata = () => finish();
        video.onerror = () => finish(Error("영상을 재생할 수 없습니다."));
        if (signal?.aborted) abort();
      });
    throwIfAborted(signal);
    // The still frame is drawn into a canvas of at most ~1 MP, so a 4K poster
    // would only hold 33 MB of pixels nobody sees. Keep the long edge at 1920.
    const posterScale = Math.min(1, POSTER_MAX_EDGE / Math.max(video.videoWidth, video.videoHeight));
    const image =
      poster ||
      (posterScale < 1
        ? await createImageBitmap(video, {
            resizeWidth: Math.max(1, Math.round(video.videoWidth * posterScale)),
            resizeHeight: Math.max(1, Math.round(video.videoHeight * posterScale)),
            resizeQuality: "high",
          })
        : await createImageBitmap(video));
    if (signal?.aborted) { if (image !== poster) image.close(); throwIfAborted(signal); }
    return {
      mime,
      width: video.videoWidth,
      height: video.videoHeight,
      frames: [{ image, delay: 0 }],
      videoUrl,
      duration: video.duration,
      encodedBytes: blob?.size || 0,
    };
  } catch (error) {
    if (!directURL) URL.revokeObjectURL(videoUrl);
    /** @type {ImageBitmap | null} */ (poster)?.close();
    throw error;
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
    video.remove();
  }
}
/**
 * @param {string} url
 * @param {string} mime
 * @param {ImageBitmap | null} [poster]
 * @param {DecodeOptions} [options]
 */
export const decodeVideoURL = (url, mime, poster, options) =>
  decodeVideo(url, mime, poster, true, options);
/**
 * @param {Blob | Uint8Array<ArrayBuffer> | string} data a Blob, bytes, or base64 text
 * @param {string} mime
 * @param {ImageBitmap | null} [poster]
 * @param {DecodeOptions} [options]
 * @returns {Promise<DecodedMedia>}
 */
export async function decodeMedia(data, mime, poster = null, options = {}) {
  const { signal } = options;
  throwIfAborted(signal);
  if (data instanceof Blob) {
    if (
      data.size >
      (isVideoMime(mime) ? MEDIA_LIMITS.videoBytes : MEDIA_LIMITS.bytes)
    )
      throw Error("미디어 파일 크기 제한을 초과했습니다.");
    if (isVideoMime(mime)) return decodeVideo(data, mime, poster, false, options);
    data = new Uint8Array(await data.arrayBuffer());
  }
  const bytes =
    typeof data === "string"
      ? Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
      : data;
  const video = isVideoMime(mime);
  if (bytes.length > (video ? MEDIA_LIMITS.videoBytes : MEDIA_LIMITS.bytes))
    throw Error(
      video ? "영상 파일 크기 제한을 초과했습니다." : "이미지 크기 제한",
    );
  throwIfAborted(signal);
  if (video) return decodeVideo(bytes, mime, poster, false, options);
  if (mime === "image/gif")
    return await new Promise((resolve, reject) => {
      const url = URL.createObjectURL(
        new Blob([gifWorkerSource], { type: "text/javascript" }),
      );
      /** @type {Worker} */
      let worker;
      try {
        worker = new Worker(url);
      } catch (error) {
        URL.revokeObjectURL(url);
        reject(error);
        return;
      }
      const clean = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        worker.terminate();
        URL.revokeObjectURL(url);
      };
      const timer = setTimeout(() => {
        clean();
        reject(Error("GIF 디코딩 시간이 초과되었습니다."));
      }, 5000);
      const abort = () => { clean(); reject(signal?.reason); };
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) { abort(); return; }
      worker.onerror = () => {
        clean();
        reject(Error("GIF 디코딩에 실패했습니다."));
      };
      worker.onmessage = (event) => {
        clean();
        if (!event.data.ok) {
          reject(Error(event.data.error));
          return;
        }
        resolve({
          mime,
          width: event.data.width,
          height: event.data.height,
          frames: event.data.frames,
          loops: event.data.loops,
        });
      };
      worker.postMessage(bytes.buffer, [bytes.buffer]);
    });
  const image = await createImageBitmap(new Blob([bytes], { type: mime }));
  if (signal?.aborted) { image.close(); throwIfAborted(signal); }
  if (
    !image.width ||
    !image.height ||
    image.width > 16384 ||
    image.height > 16384 ||
    image.width * image.height > 32000000
  ) {
    image.close();
    throw Error("이미지 크기 제한");
  }
  return {
    mime,
    width: image.width,
    height: image.height,
    frames: [{ image, delay: 0 }],
  };
}
/**
 * Pixel size of what a canvas draw reads: a video's current frame, a (possibly
 * downscaled) poster bitmap, or the media's own size when the source has none.
 * @param {CanvasImageSource} source
 * @param {{ width: number, height: number }} media
 * @returns {[number, number]}
 */
export function sourceSize(source, media) {
  const value = /** @type {{ videoWidth?: number, videoHeight?: number, width?: unknown, height?: unknown }} */ (source);
  /** @param {unknown} n */
  const usable = (n) => typeof n === "number" && Number.isFinite(n) && n > 0;
  if (usable(value.videoWidth) && usable(value.videoHeight))
    return [/** @type {number} */ (value.videoWidth), /** @type {number} */ (value.videoHeight)];
  if (usable(value.width) && usable(value.height))
    return [/** @type {number} */ (value.width), /** @type {number} */ (value.height)];
  return [Math.max(1, media.width), Math.max(1, media.height)];
}
/** @type {Set<MediaPlayer>} */
const activePlayers = new Set();
/** @type {Set<MediaPlayer>} */
const pausedPlayers = new Set();
/** @type {WeakMap<DecodedMedia, import("../core/media-timeline.ts").Timeline>} */
const timelines = new WeakMap();
/** @type {ReturnType<typeof setTimeout> | null} */
let clockTimer = null;
const scheduleClock = () => {
  clearTimeout(clockTimer ?? undefined);
  if (!activePlayers.size) {
    clockTimer = null;
    return;
  }
  let wait = 1000;
  const now = performance.now();
  const advanced = new Set();
  for (const player of activePlayers) {
    // Every active player's media has a timeline (setPlaying creates it first).
    const timeline = /** @type {import("../core/media-timeline.ts").Timeline} */ (
      timelines.get(player.media)
    );
    if (!advanced.has(player.media) && now >= timeline.next) {
      advanceTimeline(
        timeline,
        (player.media.delays ||= player.media.frames.map(
          (/** @type {MediaFrame} */ frame) => frame.delay,
        )),
        player.media.loops || 0,
        now,
      );
      if (timeline.ended) {
        for (const candidate of activePlayers)
          if (candidate.media === player.media) activePlayers.delete(candidate);
        continue;
      }
      advanced.add(player.media);
    }
    if (player.lastFrame !== timeline.index) {
      player.index = timeline.index;
      player.draw();
    }
    wait = Math.min(wait, Math.max(20, timeline.next - now));
  }
  clockTimer = activePlayers.size ? setTimeout(scheduleClock, wait) : null;
};
export class MediaPlayer {
  /**
   * @param {DecodedMedia} media
   * @param {HTMLElement} parent
   * @param {MediaFit} [fit]
   * @param {MediaPosition} [position]
   */
  constructor(media, parent, fit = "contain", position = { x: 0.5, y: 0.5 }) {
    this.media = media;
    this.parent = parent;
    this.canvas = document.createElement("canvas");
    const rect = parent.getBoundingClientRect();
    const scale = Math.min(
      1,
      Math.sqrt(1048576 / Math.max(1, rect.width * rect.height)),
    );
    this.canvas.width = Math.max(1, Math.round(rect.width * scale));
    this.canvas.height = Math.max(1, Math.round(rect.height * scale));
    this.cssWidth = rect.width;
    this.fit = fit;
    this.position = position;
    this.viewportTop = 0;
    Object.assign(this.canvas.style, {
      position: "absolute",
      inset: "0",
      width: "100%",
      height: "100%",
      pointerEvents: "none",
    });
    parent.append(this.canvas);
    this.context = /** @type {CanvasRenderingContext2D} */ (
      this.canvas.getContext("2d")
    );
    this.index = 0;
    this.loops = 0;
    this.draw();
    if (media.videoUrl) {
      /** @type {HTMLVideoElement | undefined} */
      this.video = document.createElement("video");
      this.video.muted = true;
      this.video.loop = true;
      this.video.playsInline = true;
      this.video.preload = "none";
      Object.assign(this.video.style, {
        position: "absolute",
        inset: "0",
        width: "100%",
        height: "100%",
        pointerEvents: "none",
        display: "none",
      });
      this.videoAppearance();
      parent.append(this.video);
    }
  }
  videoAppearance() {
    if (!this.video) return;
    const fit = this.fit === "stretch" ? "fill" : this.fit === "tile" ? "cover" : this.fit;
    this.video.style.objectFit = fit;
    this.video.style.objectPosition =
      this.position.x * 100 + "% " + this.position.y * 100 + "%";
    this.syncVideoLayer();
  }
  // A video cannot repeat itself, so a tiled video stays composited but
  // transparent and each decoded frame is painted onto the canvas as a pattern.
  syncVideoLayer() {
    if (!this.video || this.video.style.display !== "block") return;
    const tiled = this.fit === "tile";
    this.video.style.opacity = tiled ? "0" : "";
    this.canvas.style.visibility = tiled ? "visible" : "hidden";
    if (tiled) this.paintVideoTiles();
  }
  paintVideoTiles() {
    const video = this.video;
    if (!video?.requestVideoFrameCallback) return;
    // A paused video may never deliver a pending callback; start a fresh one.
    if (this.tileFrame) video.cancelVideoFrameCallback?.(this.tileFrame);
    const step = () => {
      /** @type {number | null} */
      this.tileFrame = null;
      if (this.disposed || this.fit !== "tile" || video.style.display !== "block") return;
      this.context.clearRect(0, 0, this.canvas.width, this.canvas.height);
      this.paintFitted(this.context, video, this.canvas.width, this.canvas.height);
      if (!video.paused) this.tileFrame = video.requestVideoFrameCallback(step);
    };
    this.tileFrame = video.requestVideoFrameCallback(step);
  }
  /**
   * @param {CanvasRenderingContext2D} context
   * @param {CanvasImageSource} source
   * @param {number} cw
   * @param {number} ch
   */
  paintFitted(context, source, cw, ch) {
    const m = this.media;
    if (this.fit === "tile") {
      // Tiles keep the image's CSS size; the canvas may be rendered below 1:1.
      const ratio = cw / Math.max(1, this.cssWidth || cw);
      const width = Math.max(1, m.width * ratio),
        height = Math.max(1, m.height * ratio);
      /** @type {(span: number, size: number, at: number) => number} */
      const offset = (span, size, at) => {
        const start = ((span - size) * at) % size;
        return start > 0 ? start - size : start;
      };
      const x = offset(cw, width, this.position.x),
        y = offset(ch, height, this.position.y);
      const pattern = context.createPattern?.(source, "repeat");
      if (pattern?.setTransform && typeof globalThis.DOMMatrix === "function") {
        // The pattern repeats the source at its own pixel size: a downscaled
        // video poster is smaller than the video, so scale from what is drawn.
        const [sourceWidth, sourceHeight] = sourceSize(source, m);
        pattern.setTransform(new globalThis.DOMMatrix([width / sourceWidth, 0, 0, height / sourceHeight, x, y]));
        context.fillStyle = pattern;
        context.fillRect(0, 0, cw, ch);
        return;
      }
      if (Math.ceil(cw / width + 1) * Math.ceil(ch / height + 1) <= 4096) {
        for (let top = y; top < ch; top += height)
          for (let left = x; left < cw; left += width)
            context.drawImage(source, left, top, width, height);
        return;
      }
    }
    let width = cw,
      height = ch;
    if (this.fit !== "stretch") {
      const scale =
        this.fit === "cover"
          ? Math.max(cw / m.width, ch / m.height)
          : Math.min(cw / m.width, ch / m.height);
      width = m.width * scale;
      height = m.height * scale;
    }
    context.drawImage(
      source,
      (cw - width) * this.position.x,
      (ch - height) * this.position.y,
      width,
      height,
    );
  }
  draw() {
    this.context.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.paintFitted(
      this.context,
      this.media.frames[this.index].image,
      this.canvas.width,
      this.canvas.height,
    );
    this.lastFrame = this.index;
  }
  /** @param {HTMLCanvasElement} canvas */
  snapshot(canvas) {
    canvas.style.visibility = "visible";
    if (
      !this.video ||
      this.video.readyState < 2 ||
      this.video.style.display === "none" ||
      this.fit === "tile"
    ) {
      /** @type {CanvasRenderingContext2D} */ (canvas.getContext("2d")).drawImage(this.canvas, 0, 0);
      return;
    }
    const context = /** @type {CanvasRenderingContext2D} */ (canvas.getContext("2d"));
    context.clearRect(0, 0, canvas.width, canvas.height);
    this.paintFitted(context, this.video, canvas.width, canvas.height);
  }
  /**
   * @param {MediaFit} fit
   * @param {MediaPosition} position
   */
  updateAppearance(fit, position) {
    if (
      this.fit === fit &&
      this.position.x === position.x &&
      this.position.y === position.y
    )
      return;
    this.fit = fit;
    this.position = position;
    this.draw();
    this.videoAppearance();
  }
  setPlaybackRate(rate = 1) {
    if (!this.video) return;
    const next = Number.isFinite(rate) && rate >= 0.1 && rate <= 4 ? rate : 1;
    this.video.defaultPlaybackRate = next;
    this.video.playbackRate = next;
  }
  /** @param {number} top */
  setViewportTop(top) {
    const next = Number.isFinite(top) ? Math.max(0, top) : 0;
    if (this.viewportTop === next) return;
    this.viewportTop = next;
    this.resize();
  }
  resize() {
    const rect = this.parent.getBoundingClientRect();
    this.cssWidth = rect.width;
    const top = Math.min(this.viewportTop, Math.max(0, rect.height - 1));
    const availableHeight = Math.max(1, rect.height - top);
    if (this.appliedViewportTop !== top) {
      for (const element of /** @type {HTMLElement[]} */ ([this.canvas, this.video].filter(Boolean))) {
        element.style.top = `${top}px`;
        element.style.height = top ? `calc(100% - ${top}px)` : "100%";
      }
      /** @type {number | undefined} */
      this.appliedViewportTop = top;
    }
    const scale = Math.min(
      1,
      Math.sqrt(1048576 / Math.max(1, rect.width * availableHeight)),
    );
    const width = Math.max(1, Math.round(rect.width * scale));
    const height = Math.max(1, Math.round(availableHeight * scale));
    if (this.canvas.width === width && this.canvas.height === height) return;
    this.canvas.width = width;
    this.canvas.height = height;
    this.draw();
  }
  /** @param {boolean | undefined} play */
  setPlaying(play) {
    /** @type {boolean | undefined} */
    this.playRequested = play;
    if (this.video) {
      const video = this.video; // Assigned once in the constructor.
      if (play && !this.visibilityPaused) {
        if (!this.videoSourceSet) {
          this.video.src = /** @type {string} */ (this.media.videoUrl);
          this.videoSourceSet = true;
        }
        if (!this.video.paused) return;
        this.video
          .play()
          .then(() => {
            if (this.disposed || !this.playRequested || this.visibilityPaused) {
              video.pause();
              return;
            }
            if (!video.paused) {
              video.style.display = "block";
              this.syncVideoLayer();
            }
          })
          .catch(() => {
            if (!this.disposed && video.paused) {
              video.style.display = "none";
              this.canvas.style.visibility = "visible";
            }
          });
      } else if (!play) {
        this.video.pause();
        if (this.video.readyState) this.video.currentTime = 0;
        this.video.style.display = "none";
        this.video.style.opacity = "";
        this.canvas.style.visibility = "visible";
        if (this.fit === "tile") this.draw();
      }
      return;
    }
    if (this.media.frames.length < 2) return;
    if (play && (this.scrollPaused || this.visibilityPaused)) {
      pausedPlayers.add(this);
      return;
    }
    if (!play) {
      pausedPlayers.delete(this);
      const wasPlaying = activePlayers.delete(this);
      if (wasPlaying && !activePlayers.size) {
        clearTimeout(clockTimer ?? undefined);
        clockTimer = null;
      }
      if (
        ![...activePlayers, ...pausedPlayers].some(
          (player) => player.media === this.media,
        )
      )
        timelines.delete(this.media);
      if (this.index === 0) return;
      this.index = 0;
      this.draw();
      return;
    }
    if (activePlayers.has(this)) return;
    if (!timelines.has(this.media))
      timelines.set(
        this.media,
        createTimeline(performance.now(), this.media.frames[0].delay),
      );
    if (timelines.get(this.media)?.ended) {
      this.index = this.media.frames.length - 1;
      if (this.lastFrame !== this.index) this.draw();
      return;
    }
    activePlayers.add(this);
    if (!clockTimer) scheduleClock();
  }
  /** @param {boolean} value */
  pause(value) {
    // Native video playback runs independently of the GIF redraw clock during scrolling.
    if (this.video) return;
    if (this.scrollPaused === value) return;
    /** @type {boolean | undefined} */
    this.scrollPaused = value;
    this.refreshPause();
  }
  /** @param {boolean} visible */
  setVisible(visible) {
    const value = !visible;
    if (this.visibilityPaused === value) return;
    /** @type {boolean | undefined} */
    this.visibilityPaused = value;
    if (this.video) {
      if (value) this.video.pause();
      else this.setPlaying(this.playRequested);
    } else this.refreshPause();
  }
  refreshPause() {
    const value = !!(this.scrollPaused || this.visibilityPaused);
    if (this.clockPaused === value || this.media.frames.length < 2) return;
    /** @type {boolean | undefined} */
    this.clockPaused = value;
    const timeline = timelines.get(this.media);
    if (value) {
      if (this.playRequested) pausedPlayers.add(this);
      activePlayers.delete(this);
      if (
        timeline &&
        ![...activePlayers].some((player) => player.media === this.media)
      )
        pauseTimeline(timeline, performance.now());
      if (!activePlayers.size) {
        clearTimeout(clockTimer ?? undefined);
        clockTimer = null;
      }
    } else {
      pausedPlayers.delete(this);
      if (timeline?.pausedAt !== undefined) {
        resumeTimeline(timeline, performance.now());
      }
      this.setPlaying(this.playRequested);
    }
  }
  dispose() {
    this.disposed = true;
    pausedPlayers.delete(this);
    this.setPlaying(false);
    if (this.video) {
      this.video.removeAttribute("src");
      this.video.load();
      this.video.remove();
    }
    this.canvas.width = this.canvas.height = 0;
    this.canvas.remove();
  }
}
