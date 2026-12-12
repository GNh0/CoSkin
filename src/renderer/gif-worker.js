// @ts-check
import { parseGIF, decompressFrames } from "gifuct-js";
import { inspectGif, MEDIA_LIMITS } from "../core/media-limits.js";
/** The DOM lib types `self` as a Window; this module runs as a dedicated worker. */
/** @typedef {{ postMessage(message: unknown, transfer?: Transferable[]): void }} WorkerScope */
/** @typedef {OffscreenCanvasRenderingContext2D} Context2D */
self.onmessage = (event) => {
  try {
    const bytes = new Uint8Array(event.data);
    const metadata = inspectGif(bytes);
    const parsed = parseGIF(bytes.buffer);
    const frames = decompressFrames(parsed, true);
    if (frames.length !== metadata.frames) throw Error("GIF 프레임 수 불일치");
    const canvas = new OffscreenCanvas(metadata.width, metadata.height),
      context = /** @type {Context2D} */ (canvas.getContext("2d"));
    // Players draw into a canvas of at most ~1 MP. Storing every frame at
    // full size only multiplies memory (a large GIF reached ~128 MB of RGBA).
    const scale = Math.min(
      1,
      Math.sqrt(1048576 / (metadata.width * metadata.height)),
    );
    const scaled =
      scale < 1
        ? new OffscreenCanvas(
            Math.max(1, Math.round(metadata.width * scale)),
            Math.max(1, Math.round(metadata.height * scale)),
          )
        : null;
    const scaledContext = /** @type {Context2D} */ (scaled?.getContext("2d"));
    const patchCanvas = new OffscreenCanvas(1, 1),
      patchContext = /** @type {Context2D} */ (patchCanvas.getContext("2d"));
    /** @type {{ image: ImageBitmap, delay: number }[]} */
    const output = [];
    /** @type {(import("gifuct-js").ParsedFrame & { snapshot: ImageData | null }) | null} */
    let previous = null;
    for (const frame of frames) {
      if (previous?.disposalType === 2)
        context.clearRect(
          previous.dims.left,
          previous.dims.top,
          previous.dims.width,
          previous.dims.height,
        );
      else if (previous?.disposalType === 3 && previous.snapshot)
        context.putImageData(previous.snapshot, 0, 0);
      const snapshot =
        frame.disposalType === 3
          ? context.getImageData(0, 0, metadata.width, metadata.height)
          : null;
      patchCanvas.width = frame.dims.width;
      patchCanvas.height = frame.dims.height;
      patchContext.putImageData(
        new ImageData(
          /** @type {Uint8ClampedArray<ArrayBuffer>} */ (frame.patch),
          frame.dims.width,
          frame.dims.height,
        ),
        0,
        0,
      );
      context.drawImage(patchCanvas, frame.dims.left, frame.dims.top);
      const delay = Math.max(MEDIA_LIMITS.minDelayMs, frame.delay || 100);
      if (scaled) {
        scaledContext.clearRect(0, 0, scaled.width, scaled.height);
        scaledContext.drawImage(canvas, 0, 0, scaled.width, scaled.height);
        output.push({ image: scaled.transferToImageBitmap(), delay });
      } else {
        output.push({ image: canvas.transferToImageBitmap(), delay });
        /* transfer clears the canvas; restore the composite for the next disposal step. */
        context.drawImage(output[output.length - 1].image, 0, 0);
      }
      previous = { ...frame, snapshot };
    }
    /** @type {WorkerScope} */ (/** @type {unknown} */ (self)).postMessage(
      {
        ok: true,
        width: metadata.width,
        height: metadata.height,
        loops: metadata.loops,
        frames: output,
      },
      output.map((f) => f.image),
    );
  } catch (error) {
    /** @type {WorkerScope} */ (/** @type {unknown} */ (self)).postMessage({
      ok: false,
      error: String(/** @type {any} */ (error).message || error),
    });
  }
};
