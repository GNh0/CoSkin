// @ts-check
import { rowRadius } from "./row-radius.js";
import { keyframes } from "../core/engine.ts";
import { MediaPlayer } from "./media.js";
import { NativePaintScope } from "./native-paint.js";
import { NativePseudoPaint } from "./pseudo-paint.js";
import { TextPaint } from "./text-paint.js";
import { blendColors, readableThemeColor } from "../core/theme-colors.js";
import { containedBackgroundTop } from "./media-viewport.js";
import { nativeIconFor, ThreadIconLayout } from "./thread-icon.js";
import { defaultPaint } from "./profile-selectors.js";
import { contentTopOf } from "./shell-geometry.js";
/** @typedef {import("../core/contracts.ts").LayerName} LayerName */
/** @typedef {import("../core/contracts.ts").Motion} Motion */
/** @typedef {import("../core/contracts.ts").EventName} EventName */
/** @typedef {import("../core/custom-effects.ts").RuntimeEffect} RuntimeEffect */
/** @typedef {import("./adapter-paint.js").PaintSource} PaintSource */
/** @typedef {import("./media.js").DecodedMedia} DecodedMedia */
/** Resolved layer style; theme typography adds `cascade`. */
/** @typedef {import("../core/contracts.ts").LayerStyle & { cascade?: boolean }} DecorationLayerStyle */
/** @typedef {Partial<Record<LayerName, DecorationLayerStyle | null>>} DecorationStyle */
/**
 * A discovered paint target (see adapter.js DiscoveredTarget).
 * @typedef {{
 *   target: string,
 *   el: Element,
 *   item?: string | null,
 *   paintSources?: (retained: Map<Element, PaintSource>) => PaintSource[],
 * }} DecorationTarget
 */
/** @typedef {(path: string) => DecodedMedia | "" | null | undefined} DecorationAsset */
/** Computed style read by property name (keyframe keys are camelCase CSS properties). */
/** @typedef {Record<string, string>} StyleRecord */
/**
 * @param {string | null | undefined} color
 * @param {number | null} [opacity]
 */
const rgba = (color, opacity = 1) => {
  const v = parseInt((color || "#000000").slice(1), 16);
  return `rgba(${v >> 16},${(v >> 8) & 255},${v & 255},${opacity})`;
};
/**
 * @param {RuntimeEffect} effect
 * @param {Element} element
 */
const animationFrames = (effect, element) => {
  const style = getComputedStyle(element);
  return keyframes(effect, {
    opacity: Number(style.opacity),
    filter: style.filter,
  });
};
/**
 * @param {{ target: string, el: Element }} target
 * @param {(element: Element) => { borderRadius: string }} [computed]
 */
export const nativeRadiusFor = (target, computed = getComputedStyle) => {
  const surface =
    target.target === "composer.surface"
      ? target.el.querySelector(defaultPaint.composerVariant) || target.el
      : target.el;
  return computed(surface).borderRadius;
};
// Decoration layers stay within the target paint box; native content and input remain intact.
export class Decoration {
  /**
   * @param {DecorationTarget} target
   * @param {DecorationAsset} asset
   */
  constructor(target, asset) {
    this.target = target;
    // Native overflow clips paint; viewport visibility never writes DOM hidden attributes.
    this.hidden = false;
    this.asset = asset;
    /** Every layer is created below. */
    this.layers = /** @type {Record<LayerName, HTMLDivElement>} */ ({});
    /** @type {Animation[]} */
    this.animations = [];
    this.restore = [];
    /** @type {Map<LayerName, MediaPlayer>} */
    this.players = new Map();
    /** @type {Element[]} */
    this.clipAncestors = [];
    /** @type {ReturnType<typeof setTimeout> | undefined} Set by DecorationManager while closing. */
    this.closingTimer; // Declaration only.
    for (
      let ancestor = target.el.parentElement;
      ancestor;
      ancestor = ancestor.parentElement
    ) {
      const style = getComputedStyle(ancestor);
      if (/(auto|scroll|hidden|clip)/.test(style.overflowX + style.overflowY))
        this.clipAncestors.push(ancestor);
    }
    this.nativeRadius = nativeRadiusFor(target);
    // Paint targets are HTML elements; DecorationTarget keeps the adapter's Element type.
    this.originalPosition = /** @type {HTMLElement} */ (target.el).style.position;
    this.originalIsolation = /** @type {HTMLElement} */ (target.el).style.isolation;
    if (getComputedStyle(target.el).position === "static")
      /** @type {HTMLElement} */ (target.el).style.position = "relative";
    /** @type {HTMLElement} */ (target.el).style.isolation = "isolate";
    this.root = document.createElement("div");
    this.root.dataset.coskinDecoration = "";
    Object.assign(this.root.style, {
      position: "absolute",
      inset: "0",
      pointerEvents: "none",
      zIndex: "-1",
      overflow: "hidden",
      borderRadius: getComputedStyle(target.el).borderRadius,
    });
    target.el.prepend(this.root);
    for (const name of /** @type {LayerName[]} */ (["background", "decoration", "border", "icon", "text"])) {
      const el = document.createElement("div");
      el.dataset.coskinLayer = name;
      Object.assign(el.style, {
        position: "absolute",
        inset: "0",
        pointerEvents: "none",
      });
      this.root.append(el);
      this.layers[name] = el;
    }
    this.icon = nativeIconFor(target);
    if (target.target === "sidebar.thread-row")
      this.threadIconLayout = new ThreadIconLayout(target.el);
    this.paintScope = new NativePaintScope();
    this.pseudoPaint = new NativePseudoPaint(
      target.el.ownerDocument || document,
    );
    /** @type {Map<Element, PaintSource>} */
    this.paintSources = new Map();
    /** @type {PaintSource[]} */
    this.paintSurfaces = [];
    if (target.target === "summary.surface") {
      this.summaryStyles = document.createElement("style");
      this.summaryStyles.dataset.coskinUi = "";
      this.summaryStyles.textContent =
        defaultPaint.summaryPanel +
        "[data-coskin-summary-paint] header::before { background-color:var(--coskin-summary-header-paint)!important; background-image:none!important; }";
      target.el.append(this.summaryStyles);
    }
    this.updatePaintSurfaces();
  }
  updatePaintSurfaces() {
    const descriptors = this.target.paintSources?.(this.paintSources) || [];
    const current = descriptors.map((source) => source.element);
    for (const [element, original] of this.paintSources) {
      if (current.includes(element)) continue;
      this.restorePaintSurface(original);
      this.paintSources.delete(element);
    }
    for (const source of descriptors) {
      const {
        element,
        clearImage,
        summaryHeader,
        chromeHeader,
        panelBackdrop,
        fileTree,
        clearBorder,
        clearShadow,
      } = source;
      this.paintSources.set(element, source);
      if (this.style?.background && !source.pseudoOnly) {
        const paint =
          summaryHeader || chromeHeader || panelBackdrop
            ? rgba(
                this.style.background.color,
                chromeHeader
                  ? 0.96
                  : panelBackdrop
                    ? 0.45
                    : (this.style.background.opacity ?? 1),
              )
            : "transparent";
        if (!source.preserveBackground)
          this.paintScope.set(element, "background-color", paint);
        if (clearBorder)
          this.paintScope.set(element, "border-color", "transparent");
        if (clearShadow) this.paintScope.set(element, "box-shadow", "none");
        if (chromeHeader || source.chromeText) this.paintChromeText(element);
        if (summaryHeader)
          this.paintScope.set(element, "--coskin-summary-header-paint", paint);
        if (fileTree) {
          this.paintScope.set(element, "--trees-bg-override", "transparent");
          this.paintScope.set(element, "--color-surface", "transparent");
        }
        if (clearImage)
          this.paintScope.set(element, "background-image", "none");
      }
    }
    this.paintSurfaces = [...this.paintSources.values()];
    this.pseudoPaint?.sync(this.style?.background ? this.paintSurfaces : []);
  }
  /** @param {Element} element */
  paintChromeText(element) {
    const background = this.style?.background?.color || "#17191f";
    const color = readableThemeColor(this.style?.border?.color || "#ffffff", [
      blendColors(background, "#ffffff", 0.96),
      blendColors(background, "#000000", 0.96),
    ]);
    this.paintScope.set(element, "color", color);
    this.paintScope.set(element, "--coskin-font-color", color);
    this.paintScope.set(element, "--coskin-font-shadow", "none");
  }
  /** @param {DecorationStyle | null} [style] */
  set(style = {}) {
    /** @type {DecorationStyle} */
    const nextStyle = style || {};
    const fingerprint = JSON.stringify(nextStyle);
    const resolvedMedia = new Map(
      /** @type {[LayerName, DecorationLayerStyle | null | undefined][]} */ (Object.entries(nextStyle))
        .filter(([, value]) => value?.image)
        .map(([name, value]) => [name, this.asset(/** @type {string} */ (value?.image))]),
    );
    const mediaUnchanged = [...resolvedMedia].every(([name, media]) =>
      media ? this.players.get(name)?.media === media : !this.players.has(name),
    );
    if (this.styleFingerprint === fingerprint && mediaUnchanged) return;
    const needsPosition =
      !this.style ||
      JSON.stringify(this.style.icon) !== JSON.stringify(nextStyle.icon) ||
      (!!nextStyle.icon?.image &&
        this.players.get("icon")?.media !== resolvedMedia.get("icon")) ||
      !!this.target.paintSources;
    /** @type {string | undefined} */
    this.styleFingerprint = fingerprint;
    /** @type {DecorationStyle | undefined} */
    this.style = nextStyle;
    if (this.summaryStyles && this.style.background)
      this.target.el.setAttribute("data-coskin-summary-paint", "");
    for (const [name, el] of /** @type {[LayerName, HTMLDivElement][]} */ (Object.entries(this.layers))) {
      // The unchanged icon already occupies its native glyph's paint box.
      // Resetting its inset here without positioning it again stretches its
      // canvas over the entire row when only another layer changes.
      if (name === "icon" && !needsPosition) continue;
      el.removeAttribute("style");
      Object.assign(el.style, {
        position: "absolute",
        inset: "0",
        pointerEvents: "none",
      });
      const v = nextStyle[name];
      el.style.display = v ? "" : "none";
      const existing = this.players.get(name);
      if (!v) {
        existing?.dispose();
        this.players.delete(name);
        continue;
      }
      if (v.image) {
        const media = resolvedMedia.get(name);
        if (existing?.media === media && media) {
          /** @type {MediaPlayer} */ (existing).updateAppearance(
            v.fit || "cover",
            v.position || { x: 0.5, y: 0.5 },
          );
        } else {
          existing?.dispose();
          this.players.delete(name);
          if (media)
            this.players.set(
              name,
              new MediaPlayer(
                media,
                el,
                v.fit || "cover",
                v.position || { x: 0.5, y: 0.5 },
              ),
            );
        }
      } else {
        existing?.dispose();
        this.players.delete(name);
      }
      this.players.get(name)?.setPlaybackRate(v.videoPlaybackRate ?? 1);
      if (name === "background") {
        el.style.backgroundColor = rgba(v.color, 1);
        el.style.opacity = String(v.opacity ?? 1);
        el.style.filter = /** @type {number} */ (v.blurPx) > 0 ? `blur(${v.blurPx}px)` : "none";
        if (
          this.target.target === "app.background" &&
          this.players.get(name)?.media
        ) {
          const contentTop = contentTopOf(document);
          el.style.clipPath = `inset(${Math.max(0, Math.min(80, contentTop))}px 0 0 0)`;
        }
        if (
          this.target.target === "sidebar.surface" &&
          !v.image &&
          /** @type {number} */ (v.blurPx) > 0
        ) {
          el.style.backgroundColor = rgba(v.color, v.opacity ?? 1);
          el.style.opacity = "1";
          el.style.filter = "none";
          el.style.backdropFilter = `blur(${v.blurPx}px)`;
        }
        this.paintScope.set(
          this.target.el,
          "background-color",
          "transparent",
          "important",
        );
        for (const surface of this.paintSurfaces) {
          if (surface.pseudoOnly) continue;
          if (surface.clearBorder)
            this.paintScope.set(surface.element, "border-color", "transparent");
          if (surface.clearShadow)
            this.paintScope.set(surface.element, "box-shadow", "none");
          if (!surface.preserveBackground)
            this.paintScope.set(
              surface.element,
              "background-color",
              surface.summaryHeader ||
                surface.chromeHeader ||
                surface.panelBackdrop
                ? rgba(
                    v.color,
                    surface.chromeHeader
                      ? 0.96
                      : surface.panelBackdrop
                        ? 0.45
                        : (v.opacity ?? 1),
                  )
                : "transparent",
              "important",
            );
          if (surface.chromeHeader || surface.chromeText)
            this.paintChromeText(surface.element);
          if (surface.summaryHeader)
            this.paintScope.set(
              surface.element,
              "--coskin-summary-header-paint",
              rgba(v.color, v.opacity ?? 1),
            );
          if (surface.fileTree) {
            this.paintScope.set(
              surface.element,
              "--trees-bg-override",
              "transparent",
            );
            this.paintScope.set(
              surface.element,
              "--color-surface",
              "transparent",
            );
          }
          if (surface.clearImage)
            this.paintScope.set(
              surface.element,
              "background-image",
              "none",
              "important",
            );
        }
        this.root.style.borderRadius =
          ["app.background", "main.surface"].includes(this.target.target) ||
          this.style.border?.radiusPx == null
            ? this.nativeRadius
            : rowRadius(
                this.target.target,
                this.style.border.radiusPx,
                this.nativeRadius,
              );
      } else if (name === "border") {
        el.style.border = `${v.widthPx || 1}px solid ${rgba(v.color, v.opacity)}`;
        el.style.borderRadius = ["app.background", "main.surface"].includes(
          this.target.target,
        )
          ? this.nativeRadius
          : rowRadius(this.target.target, v.radiusPx || 0, this.nativeRadius);
        if (v.glow)
          el.style.boxShadow = `0 0 ${v.glow}px ${rgba(v.color, v.opacity)}`;
      } else if (name === "icon") {
        if (!this.icon && !this.threadIconLayout) {
          el.style.display = "none";
          continue;
        }
        el.style.opacity = String(v.opacity ?? 1);
        if (this.threadIconLayout && !this.players.has(name))
          el.style.display = "none";
        if (v.image && this.icon && this.players.has(name)) {
          if (this.iconVisibility === undefined)
            this.iconVisibility = this.icon.style.visibility;
          this.icon.style.visibility = "hidden";
        } else this.restoreIcon();
      } else if (name === "text") {
        el.style.display = "none";
        this.textPaint ??= new TextPaint(this.target.el);
        this.textPaint.set(
          v.color ? rgba(v.color, v.opacity) : null,
          v.weight,
          v.cascade || !!v.family || !!v.weight,
          v.family,
        );
      } else el.style.opacity = String(v.opacity ?? 1);
    }
    if (!this.style.background) this.restoreBackground();
    if (!this.style.icon) this.restoreIcon();
    if (!this.style.text) this.restoreText();
    if (needsPosition) this.position();
  }
  position() {
    this.updatePaintSurfaces();
    const r = this.target.el.getBoundingClientRect();
    this.players.get("background")?.setViewportTop(
      this.target.target === "app.background" &&
        this.style?.background?.fit === "contain"
        ? containedBackgroundTop(
            r,
            this.paintSurfaces
              .filter((surface) => surface.chromeHeader)
              .map((surface) => surface.element.getBoundingClientRect()),
          )
        : 0,
    );
    const wasHidden = this.hidden;
    const icon = this.layers.icon,
      v = this.style?.icon;
    if (v && this.threadIconLayout && this.players.has("icon")) {
      Object.assign(icon.style, this.threadIconLayout.position(v, r));
    } else if (v && this.icon) {
      const ir = this.icon.getBoundingClientRect();
      const size = v.sizePx || ir.width;
      Object.assign(icon.style, {
        inset: "auto",
        left: ir.left - r.left + (ir.width - size) / 2 + "px",
        top: ir.top - r.top + (ir.height - size) / 2 + "px",
        width: size + "px",
        height: size + "px",
        padding: (v.paddingPx || 0) + "px",
        backgroundOrigin: "content-box",
        backgroundClip: "content-box",
      });
    }
    let left = Math.max(0, r.left),
      top = Math.max(0, r.top);
    let right = Math.min(innerWidth, r.right),
      bottom = Math.min(innerHeight, r.bottom);
    for (const ancestor of this.clipAncestors) {
      const clip = ancestor.getBoundingClientRect();
      left = Math.max(left, clip.left);
      top = Math.max(top, clip.top);
      right = Math.min(right, clip.right);
      bottom = Math.min(bottom, clip.bottom);
    }
    this.hidden = right <= left || bottom <= top;
    if (
      this.target.target === "composer.surface" &&
      this.paintSurfaces.length
    ) {
      const boxes = this.paintSurfaces.map((surface) =>
        surface.element.getBoundingClientRect(),
      );
      const x = Math.min(...boxes.map((box) => box.left));
      const y = Math.min(...boxes.map((box) => box.top));
      const width = Math.max(...boxes.map((box) => box.right)) - x;
      const height = Math.max(...boxes.map((box) => box.bottom)) - y;
      Object.assign(this.root.style, {
        inset: "auto",
        left: `${x - r.left}px`,
        top: `${y - r.top}px`,
        width: `${width}px`,
        height: `${height}px`,
      });
    }
    this.setPlaying(this.playRequested);
    for (const player of this.players.values()) player.resize();
    if (this.hidden) this.cancel();
    return wasHidden !== this.hidden;
  }
  /**
   * @param {Motion | null | undefined} motion
   * @param {EventName} event
   * @param {boolean} reduce
   * @param {Map<string, Record<string, string>>} [continuation] computed values a
   *   replaced ghost layer had, so the enter effect starts where the exit left off
   */
  play(motion, event, reduce, continuation = new Map()) {
    // Clicks bubble to every containing decoration (app.background holds them
    // all). A click with no click effects must not cancel a running idle loop.
    if (
      event === "click" &&
      !reduce &&
      !(motion?.mode === "effects" && motion.events?.click?.length)
    )
      return;
    this.cancel();
    if (
      reduce ||
      motion?.mode !== "effects" ||
      this.target.el.matches(':disabled,[aria-disabled="true"]') ||
      this.hidden ||
      document.hidden
    )
      return;
    for (const effect of motion.events?.[event] || []) {
      for (const el of this.effectTargets(effect)) {
        const frames = animationFrames(effect, el);
        if (continuation.has(effect.layer))
          Object.assign(frames[0], continuation.get(effect.layer));
        const a = el.animate(frames, {
          duration: effect.durationMs,
          delay: effect.delayMs,
          easing: effect.easing,
          iterations:
            effect.iterations === "infinite" ? Infinity : effect.iterations,
          fill: "none",
        });
        this.ownAnimation(a);
      }
    }
    // Idle resumes after enter, and after a click effect replaced it.
    if ((event === "enter" || event === "click") && motion.events?.idle?.length) {
      const generation = this.animationGeneration;
      Promise.allSettled(
        this.animations.map((animation) => animation.finished),
      ).then(() => {
        if (
          generation !== this.animationGeneration ||
          this.hidden ||
          document.hidden
        )
          return;
        for (const effect of /** @type {RuntimeEffect[]} */ (motion?.events?.idle)) {
          for (const layer of this.effectTargets(effect)) {
            const animation = layer.animate(animationFrames(effect, layer), {
              duration: effect.durationMs,
              delay: effect.delayMs,
              easing: effect.easing,
              iterations:
                effect.iterations === "infinite" ? Infinity : effect.iterations,
              fill: "none",
            });
            this.ownAnimation(animation);
          }
        }
      });
    }
  }
  /**
   * @param {RuntimeEffect} effect
   * @returns {Element[]}
   */
  effectTargets(effect) {
    if (effect.layer === "text") {
      return [...this.target.el.querySelectorAll("span,p,strong,em")].filter(
        (element) =>
          element.children.length === 0 &&
          element.textContent.trim() &&
          !element.closest(
            '[data-coskin-decoration],[data-coskin-ui],[aria-hidden="true"]',
          ),
      );
    }
    const layer = this.layers[effect.layer];
    if (effect.layer === "icon" && layer.style.display === "none" && this.icon)
      return [this.icon];
    if (layer.style.display === "none") return [];
    if (effect.effect === "gradient.move") {
      let gradient = /** @type {HTMLElement | null} */ (layer.querySelector("[data-coskin-gradient]"));
      if (!gradient) {
        gradient = document.createElement("div");
        gradient.dataset.coskinGradient = "";
        Object.assign(gradient.style, {
          position: "absolute",
          inset: "0",
          pointerEvents: "none",
          backgroundImage: `linear-gradient(110deg,transparent,${rgba(/** @type {DecorationStyle} */ (this.style)[effect.layer]?.color || "#ffffff", 0.3)},transparent)`,
          backgroundSize: "200% 100%",
        });
        layer.append(gradient);
      }
      return [gradient];
    }
    return [layer];
  }
  /**
   * @param {DecorationStyle | null | undefined} style
   * @param {Motion | null | undefined} motion
   * @param {Motion | null | undefined} previous
   * @param {boolean} reduce
   */
  transition(style, motion, previous, reduce) {
    // merge() resolves `style: null` (clear inherited style) to null; that is
    // "no layers", not an error.
    style ||= {};
    let exitDuration = 0;
    /** @type {Map<string, Record<string, string>>} */
    const continuation = new Map();
    if (this.ghost && !reduce && motion?.mode === "effects")
      for (const effect of motion.events?.enter || []) {
        const element = /** @type {HTMLElement | null} */ (this.ghost.querySelector(
          `[data-coskin-layer="${effect.layer}"]`,
        ));
        if (!element || element.style.display === "none") continue;
        const computed = /** @type {StyleRecord} */ (/** @type {unknown} */ (getComputedStyle(element)));
        const properties = [
          ...new Set(
            animationFrames(effect, element).flatMap((frame) =>
              Object.keys(frame).filter((property) => property !== "offset"),
            ),
          ),
        ];
        continuation.set(
          effect.layer,
          Object.fromEntries(
            properties.map((property) => [property, computed[property]]),
          ),
        );
      }
    const paintedLayers = /** @type {[LayerName, DecorationLayerStyle][]} */ (Object.entries(this.style || {}).filter(
      ([, value]) => value && (value.image || value.color),
    ));
    const samePaint =
      JSON.stringify(this.style) === JSON.stringify(style) ||
      (paintedLayers.length > 0 &&
        paintedLayers.every(([layer, previous]) => {
          const next = style[layer];
          return (
            next &&
            (previous.image
              ? next.image === previous.image
              : next.color === previous.color)
          );
        }));
    /** @type {{ element: Element, effect: RuntimeEffect, properties: string[], from: Record<string, string> }[]} */
    const returnFrames = [];
    if (
      !reduce &&
      samePaint &&
      previous?.mode === "effects" &&
      motion?.mode !== "effects"
    )
      for (const effect of previous.events?.exit || [])
        for (const element of this.effectTargets(effect)) {
          const computed = /** @type {StyleRecord} */ (/** @type {unknown} */ (getComputedStyle(element)));
          const properties = [
            ...new Set(
              animationFrames(effect, element).flatMap((frame) =>
                Object.keys(frame).filter((property) => property !== "offset"),
              ),
            ),
          ];
          returnFrames.push({
            element,
            effect,
            properties,
            from: Object.fromEntries(
              properties.map((property) => [property, computed[property]]),
            ),
          });
        }
    /** @type {HTMLDivElement | null} */
    let ghost = null;
    if (
      !reduce &&
      !samePaint &&
      previous?.mode === "effects" &&
      (previous.events?.exit || []).length
    ) {
      ghost = /** @type {HTMLDivElement} */ (this.root.cloneNode(true));
      const sourceCanvases = this.root.querySelectorAll("canvas");
      ghost.querySelectorAll("canvas").forEach((canvas, index) => {
        const player = [...this.players.values()].find(
          (player) => player.canvas === sourceCanvases[index],
        );
        if (player) player.snapshot(canvas);
        else /** @type {CanvasRenderingContext2D} */ (canvas.getContext("2d")).drawImage(sourceCanvases[index], 0, 0);
      });
      for (const video of ghost.querySelectorAll("video")) video.remove();
      ghost.removeAttribute("data-coskin-decoration");
      ghost.dataset.coskinTransition = "";
      const originals = [...this.root.children];
      [.../** @type {HTMLCollectionOf<HTMLElement>} */ (ghost.children)].forEach((copy, index) => {
        const computed = getComputedStyle(originals[index]);
        for (const property of /** @type {const} */ (["clipPath", "transform", "opacity", "filter"]))
          copy.style[property] = computed[property];
      });
    }
    this.cancel();
    this.set(style);
    this.play(motion, "enter", reduce, continuation);
    for (const { element, effect, properties, from } of returnFrames) {
      const computed = /** @type {StyleRecord} */ (/** @type {unknown} */ (getComputedStyle(element)));
      const to = Object.fromEntries(
        properties.map((property) => [property, computed[property]]),
      );
      const animation = element.animate([from, to], {
        duration: effect.durationMs,
        delay: 0,
        easing: effect.easing,
        fill: "none",
      });
      this.ownAnimation(animation);
    }
    if (ghost) {
      this.root.after(ghost);
      this.ghost = ghost;
      let duration = 0;
      for (const effect of /** @type {RuntimeEffect[]} */ (previous?.events?.exit)) {
        const layer = /** @type {HTMLElement | null} */ (ghost.querySelector(
          `[data-coskin-layer="${effect.layer}"]`,
        ));
        if (!layer || layer.style.display === "none") continue;
        const animation = layer.animate(animationFrames(effect, layer), {
          duration: effect.durationMs,
          delay: effect.delayMs,
          easing: effect.easing,
          iterations: /** @type {number} */ (effect.iterations),
          fill: "forwards",
        });
        this.ownAnimation(animation);
        duration = Math.max(
          duration,
          // Exit effects are finite (infinite iterations are idle-only).
          effect.delayMs + effect.durationMs * /** @type {number} */ (effect.iterations),
        );
      }
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      this.ghostTimer = setTimeout(() => {
        /** @type {HTMLDivElement} */ (ghost).remove();
        if (this.ghost === ghost) this.ghost = null;
      }, duration);
      exitDuration = duration;
    }
    return exitDuration;
  }
  /** @param {Animation} animation */
  ownAnimation(animation) {
    this.animations.push(animation);
    if (this.scrollPaused) {
      (this.scrollAnimations ||= new Set()).add(animation);
      animation.pause();
    }
  }
  cancel() {
    this.animationGeneration = (this.animationGeneration || 0) + 1;
    for (const a of this.animations) a.cancel();
    this.animations = [];
    this.scrollAnimations?.clear();
    clearTimeout(this.ghostTimer);
    this.ghost?.remove();
    /** @type {HTMLDivElement | null | undefined} */
    this.ghost = null;
  }
  /** @param {boolean | undefined} play */
  setPlaying(play) {
    /** @type {boolean | undefined} */
    this.playRequested = play;
    for (const [layer, player] of this.players) {
      player.setVisible(!this.hidden && !document.hidden && !this.suspended);
      player.setPlaying(play && /** @type {DecorationStyle} */ (this.style)[layer]?.imagePlayback !== "poster");
    }
  }
  /** @param {boolean} value */
  setSuspended(value) {
    /** @type {boolean | undefined} */
    this.suspended = value;
    this.setPlaying(this.playRequested);
  }
  /**
   * @param {boolean} value
   * @param {boolean} [pauseMedia]
   */
  setScrollPaused(value, pauseMedia = value) {
    if (this.scrollPaused !== value) {
      /** @type {boolean | undefined} */
      this.scrollPaused = value;
      if (value) {
        this.scrollAnimations = new Set(
          this.animations.filter(
            (animation) => animation.playState === "running",
          ),
        );
        for (const animation of this.scrollAnimations) animation.pause();
      } else {
        for (const animation of this.scrollAnimations || [])
          if (
            animation.playState === "paused" &&
            !this.hidden &&
            !document.hidden
          )
            animation.play();
        this.scrollAnimations?.clear();
      }
    }
    if (this.scrollMediaPaused !== pauseMedia) {
      /** @type {boolean | undefined} */
      this.scrollMediaPaused = pauseMedia;
      for (const player of this.players.values()) player.pause(pauseMedia);
    }
  }
  restoreIcon() {
    this.threadIconLayout?.dispose();
    if (this.icon && this.iconVisibility !== undefined) {
      this.icon.style.visibility = this.iconVisibility;
      this.iconVisibility = undefined;
    }
  }
  restoreText() {
    this.textPaint?.dispose();
    /** @type {TextPaint | null | undefined} */
    this.textPaint = null;
  }
  restoreBackground() {
    this.pseudoPaint?.sync([]);
    if (this.summaryStyles)
      this.target.el.removeAttribute("data-coskin-summary-paint");
    for (const surface of this.paintSurfaces) {
      this.restorePaintSurface(surface);
    }
    this.paintScope.release(this.target.el);
  }
  /** @param {PaintSource} surface */
  restorePaintSurface(surface) {
    this.paintScope.release(surface.element);
  }
  dispose() {
    clearTimeout(this.closingTimer);
    for (const player of this.players.values()) player.dispose();
    this.players.clear();
    this.cancel();
    this.restoreIcon();
    this.restoreText();
    this.restoreBackground();
    this.paintScope.dispose();
    this.pseudoPaint?.dispose();
    this.summaryStyles?.remove();
    if (this.summaryStyles)
      this.target.el.removeAttribute("data-coskin-summary-paint");
    this.root.dataset.coskinDisposed = ""; // Our own removal: no re-render needed.
    this.root.remove();
    /** @type {HTMLElement} */ (this.target.el).style.position = this.originalPosition;
    /** @type {HTMLElement} */ (this.target.el).style.isolation = this.originalIsolation;
  }
}
