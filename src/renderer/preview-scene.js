// @ts-check
import { decodeMedia, disposeMedia } from "./media.js";
import { isVideoMime } from "../core/media-limits.js";
import { downloadBytes, downloadBlob, throwIfAborted } from "./file-transfer.js";
import { resolve } from "../core/engine.ts";
import { applyThemeTypography } from "./theme-typography.js";
import { t } from "./messages.js";
import { readPoster, storePosterLater } from "./poster-cache.js";
import { openAssetSource, decodeAssetSource } from "./media-source.js";
/** @typedef {import("./theme-typography.js").FinalLayer} FinalLayer */
/** @typedef {Partial<Record<import("../core/contracts.ts").LayerName, FinalLayer | null>>} SceneStyle */
/**
 * Draws a code-owned sample workspace. No current Codex content is read.
 * @param {CanvasRenderingContext2D} context
 * @param {import("./file-transfer.js").HostRequester} controller
 * @param {import("../core/contracts.ts").ThemeDocument} document
 * @param {AbortSignal} [signal]
 */
export async function drawPreviewScene(context, controller, document, signal) {
  throwIfAborted(signal);
  const profile = document.theme.profiles.find(p => p.id === document.manifest.defaultProfile);
  /** @type {Map<string, SceneStyle>} */
  const styles = new Map();
  /** @type {Map<string, ImageBitmap>} */
  const images = new Map();
  /** @type {import("./media.js").DecodedMedia[]} */
  const videos = [];
  /** @type {Map<string, import("./theme-typography.js").PaletteMedia & { width: number, height: number }>} */
  const previewMedia = new Map();
  /** @type {Set<string>} */
  const animatedAssets = new Set();
  const styledProfile = {
    ...profile,
    autoTextColor: !!document.theme.autoTextColor,
    fontFamily: document.theme.fontFamily,
  };
  let loaded = false;
  /**
   * @param {string} target
   * @param {import("../core/contracts.ts").Flags} [state]
   * @returns {SceneStyle}
   */
  const style = (target, state = {}) => {
    const key = target + JSON.stringify(state);
    if (!styles.has(key)) {
      const final = resolve([profile], target, null, state);
      if (loaded)
        applyThemeTypography(
          final,
          [/** @type {import("./theme-typography.js").TypographyProfile} */ (styledProfile)],
          image => previewMedia.get(document.assets[image]),
          target
        );
      styles.set(key, final.style || {});
    }
    return /** @type {SceneStyle} */ (styles.get(key));
  };
  try {
    for (const target of [
      "app.background",
      "navigation.bar",
      "navigation.home",
      "navigation.library",
      "navigation.images",
      "sidebar.surface",
      "sidebar.project-row",
      "sidebar.thread-row",
      "main.surface",
      "composer.surface",
      "composer.send",
    ])
      for (const layer of Object.values(style(target)))
        if (layer?.image && document.assets[layer.image]) {
          throwIfAborted(signal);
          const hash = document.assets[layer.image];
          if (images.has(hash)) continue;
          const videoAsset = /\.(mp4|webm)$/i.test(layer.image);
          const poster = videoAsset ? await readPoster(controller, hash, signal) : null;
          if (poster) {
            images.set(hash, poster);
            animatedAssets.add(hash);
            continue;
          }
          const source = await openAssetSource(controller, hash, signal, undefined, { video: videoAsset });
          if (source) {
            const media = await decodeAssetSource(controller, source, signal);
            if (isVideoMime(source.mime)) {
              videos.push(media);
              images.set(hash, media.frames[0].image);
              storePosterLater(controller, hash, media.frames[0].image, signal);
            } else {
              // Only the first image is used by the static gallery card.
              images.set(hash, media.frames[0].image);
              for (const frame of media.frames.slice(1)) frame.image.close();
              if (source.mime === "image/gif") animatedAssets.add(hash);
            }
            throwIfAborted(signal);
            continue;
          }
          const transfer = await controller.request("asset-read", {
            hash,
            largeChunks: true,
          });
          const mime = transfer.mime;
          if (mime === "image/gif") animatedAssets.add(hash);
          const bytes = await (isVideoMime(mime) ? downloadBlob : downloadBytes)(controller, transfer, signal);
          throwIfAborted(signal);
          if (isVideoMime(mime)) {
            const media = await decodeMedia(bytes, mime, null, { signal });
            videos.push(media);
            images.set(hash, media.frames[0].image);
            storePosterLater(controller, hash, media.frames[0].image, signal);
          } else images.set(hash, await createImageBitmap(new Blob([bytes], { type: mime })));
          throwIfAborted(signal);
        }
    throwIfAborted(signal);
    for (const [hash, image] of images)
      previewMedia.set(hash, {
        width: image.width,
        height: image.height,
        frames: [{ image }],
        videoUrl: videos.find(media => media.frames[0].image === image)?.videoUrl,
        animated: animatedAssets.has(hash),
      });
    loaded = true;
    styles.clear();
    /**
     * @param {number} x
     * @param {number} y
     * @param {number} w
     * @param {number} h
     * @param {number} r
     */
    const rounded = (x, y, w, h, r) => {
      context.beginPath();
      context.roundRect(x, y, w, h, r);
    };
    /**
     * @param {string} target
     * @param {number} x
     * @param {number} y
     * @param {number} w
     * @param {number} h
     * @param {string} color
     * @param {number} [r]
     * @param {import("../core/contracts.ts").Flags} [state]
     */
    const surface = (target, x, y, w, h, color, r = 0, state = {}) => {
      const values = style(target, state);
      context.save();
      rounded(x, y, w, h, values.background?.radiusPx ?? r);
      context.clip();
      context.fillStyle = color;
      context.fillRect(x, y, w, h);
      for (const name of /** @type {const} */ (["background", "decoration"])) {
        const layer = values[name];
        if (!layer) continue;
        context.globalAlpha = layer.opacity ?? 1;
        if (layer.color) {
          context.fillStyle = layer.color;
          context.fillRect(x, y, w, h);
        }
        const image = images.get(document.assets[/** @type {string} */ (layer.image)]);
        if (image) {
          let iw = w,
            ih = h;
          if (layer.fit !== "stretch") {
            const factor =
              layer.fit === "contain"
                ? Math.min(w / image.width, h / image.height)
                : Math.max(w / image.width, h / image.height);
            iw = image.width * factor;
            ih = image.height * factor;
          }
          context.drawImage(
            image,
            x + (w - iw) * (layer.position?.x ?? 0.5),
            y + (h - ih) * (layer.position?.y ?? 0.5),
            iw,
            ih
          );
        }
      }
      context.restore();
      if (values.border?.color) {
        context.save();
        context.globalAlpha = values.border.opacity ?? 1;
        context.strokeStyle = values.border.color;
        context.lineWidth = values.border.widthPx ?? 1;
        rounded(x + 0.5, y + 0.5, w - 1, h - 1, values.border.radiusPx ?? r);
        context.stroke();
        context.restore();
      }
      return values;
    };
    /**
     * @param {string} value
     * @param {number} x
     * @param {number} y
     * @param {number} [size]
     * @param {string} [color]
     * @param {number} [weight]
     */
    const label = (value, x, y, size = 11, color = "#aeb5c5", weight = 400) => {
      context.fillStyle = color;
      context.font = "" + weight + " " + size + 'px "' + (document.theme.fontFamily || "Segoe UI") + '",sans-serif';
      context.fillText(value, x, y);
    };
    const mainInk = style("main.surface").text?.color || "#eff2f9";
    const sidebarInk = style("sidebar.surface").text?.color || "#aeb5c5";
    const projectInk = style("sidebar.project-row").text?.color || sidebarInk;
    const compact = context.canvas?.width <= 640;
    /** @param {string} text @param {number} x @param {number} y @param {number} width @param {string} color */
    const sample = (text, x, y, width, color) => {
      if (!compact) return label(text, x, y, 11, color);
      context.save();
      context.globalAlpha = 0.42;
      context.fillStyle = color;
      rounded(x, y - 7, width, 6, 3);
      context.fill();
      context.restore();
    };
    context.fillStyle = "#15171c";
    context.fillRect(0, 0, 640, 400);
    surface("app.background", 8, 8, 624, 384, "#1c2029", 12);
    context.fillStyle = "#ffffff09";
    context.fillRect(8, 8, 624, 25);
    label("◫", 20, 25, 14, sidebarInk);
    label("−    □    ×", 549, 25, 14, mainInk);
    // Codex 26.1209 layout: one sidebar with its own header and destination
    // list; the separate icon rail is gone.
    surface("sidebar.surface", 8, 33, 186, 359, "#191d26");
    surface("main.surface", 194, 33, 438, 359, "transparent");
    sample("Codex", 20, 58, 48, sidebarInk);
    label("⌕", 156, 58, 12, sidebarInk);
    label("✦", 174, 58, 11, sidebarInk);
    for (const [glyph, width, y] of /** @type {[string, number, number][]} */ ([
      ["✎", 58, 86],
      ["◇", 46, 108],
      ["▦", 54, 130],
    ])) {
      label(glyph, 20, y, 11, sidebarInk);
      context.fillStyle = "#69758b55";
      rounded(38, y - 7, width, 5, 2);
      context.fill();
    }
    sample(t("sampleProject"), 20, 160, 55, sidebarInk);
    surface("sidebar.project-row", 15, 170, 172, 25, "#ffffff04", 6);
    label("▱", 24, 187, 12, projectInk);
    sample(t("sampleProject"), 41, 186, 76, projectInk);
    const selected = surface("sidebar.thread-row", 15, 203, 172, 27, "#363b51", 7, { selected: true });
    sample(t("sampleChat"), 30, 221, 108, selected.text?.color || sidebarInk);
    for (let i = 0; i < 3; i++) {
      surface("sidebar.thread-row", 15, 238 + i * 31, 172, 25, "#ffffff02", 6);
      context.fillStyle = "#69758b33";
      rounded(30, 247 + i * 31, 96 - i * 16, 5, 2);
      context.fill();
    }
    context.save();
    context.textAlign = "center";
    label("✦", 413, 131, 27, mainInk);
    label(t("samplePrompt"), 413, 170, 24, mainInk, 600);
    context.restore();
    const composer = surface("composer.surface", 228, 227, 370, 104, "#2c3341", 15);
    sample(t("sampleComposer"), 244, 254, 94, composer.text?.color || "#aeb8ce");
    label("+", 245, 310, 19, "#c1cadc");
    surface("composer.send", 563, 292, 24, 24, "#c6d1e9", 12);
    label("↑", 570, 309, 15, "#252b3a", 600);
    if (!compact) label("CoSkin", 390, 361, 10, "#8e99b2");
    // The gallery can show the effective colors without another host read or sampling pixels.
    const palette = [
      style("sidebar.surface").background?.color,
      style("main.surface").background?.color,
      selected.background?.color,
      composer.border?.color,
      mainInk,
    ];
    return [...new Set(palette.filter(/** @returns {v is string} */ v => !!v))];
  } finally {
    for (const image of images.values()) if (!videos.some(media => media.frames[0].image === image)) image.close();
    for (const media of videos) disposeMedia(media);
  }
}
