// @ts-check
import { defaultCompatibility } from "./app-compatibility.js";
import { featurePageContentRoots } from "./page-surfaces.js";

import { defaultPaint, paintOf, protectedContent, selectors } from "./profile-selectors.js";

// Pane, shell and content-boundary hooks come from the app profile; the
// generic boundary (CoSkin layers, embedded/editor/media content) is code-owned.
const genericBoundary = protectedContent + ',button,[role="listitem"]';
/** @typedef {import("./app-profiles.js").ProfilePaint} ProfilePaint */
/** @typedef {import("./app-compatibility.js").CompatibilityProfile} CompatibilityProfile */
/** @typedef {Record<string, string>} SnapshotStyle */
/**
 * A discovered paint source (the shared subset; adapter-paint adds flags).
 * @typedef {object} SurfacePlan
 * @property {Element} element
 * @property {boolean} clearImage
 * @property {string} [reason]
 * @property {boolean} [pseudoOnly]
 * @property {string[]} [pseudoBackdrops]
 * @property {boolean} [preserveBackground]
 * @property {boolean} [clearBorder]
 * @property {boolean} [clearShadow]
 */
/**
 * @typedef {object} DiscoveryContext
 * @property {ParentNode} root
 * @property {Map<Element, { clearImage?: boolean }>} retained
 * @property {CompatibilityProfile} profile
 * @property {PaintSnapshot} snapshot
 * @property {string} boundary
 * @property {Map<Element, boolean>} active
 * @property {Element[]} [pageRoots]
 */
/** @type {WeakMap<ProfilePaint, { shell: string, boundary: string }>} */
const composed = new WeakMap();
/** @param {ProfilePaint} paint */
function compose(paint) {
  let value = composed.get(paint);
  if (!value)
    composed.set(
      paint,
      (value = {
        shell: selectors(paint.mainShell, paint.messagingShell, paint.paneShell),
        boundary: selectors(genericBoundary, paint.contentBoundary),
      }),
    );
  return value;
}
/** @param {ProfilePaint} paint */
const shellOf = (paint) => compose(paint).shell;
/** @param {ProfilePaint} paint */
const boundaryOf = (paint) => compose(paint).boundary;
export const paneSelector = defaultPaint.paneShell;
export const shellSelector = shellOf(defaultPaint);
export const paintBoundarySelector = boundaryOf(defaultPaint);
const inactiveSelector = '[hidden],[aria-hidden="true"],[inert]';
const styleProperties = /** @type {const} */ ([
  "position",
  "pointerEvents",
  "display",
  "visibility",
  "opacity",
  "backgroundColor",
  "backgroundImage",
  "content",
  "width",
  "height",
  "left",
  "right",
  "top",
  "bottom",
  "zIndex",
]);
const gradients = /^(?:repeating-)?(?:linear|radial|conic)-gradient\(/;

export class PaintSnapshot {
  constructor() {
    /** @type {WeakMap<Element, DOMRect>} */
    this.bounds = new WeakMap();
    /** @type {WeakMap<Element, Map<string, SnapshotStyle>>} */
    this.styles = new WeakMap();
    /** @type {WeakMap<ParentNode, Map<string, Element[]>>} */
    this.queries = new WeakMap();
    this.stats = {
      boundsReads: 0,
      boundsHits: 0,
      styleReads: 0,
      styleHits: 0,
      queries: 0,
      queryHits: 0,
      visited: 0,
      planHits: 0,
      planMisses: 0,
    };
  }
  /**
   * @param {Element} el
   * @returns {DOMRect}
   */
  rect(el) {
    if (this.bounds.has(el)) {
      this.stats.boundsHits++;
      return /** @type {DOMRect} */ (this.bounds.get(el));
    }
    this.stats.boundsReads++;
    const value = el.getBoundingClientRect();
    this.bounds.set(el, value);
    return value;
  }
  /**
   * @param {Element} el
   * @param {string} [pseudo]
   * @returns {SnapshotStyle}
   */
  style(el, pseudo = "") {
    let values = this.styles.get(el);
    if (!values) this.styles.set(el, (values = new Map()));
    if (values.has(pseudo)) {
      this.stats.styleHits++;
      return /** @type {SnapshotStyle} */ (values.get(pseudo));
    }
    this.stats.styleReads++;
    const view = el.ownerDocument?.defaultView;
    const style = view
      ? view.getComputedStyle(el, pseudo || null)
      : getComputedStyle(el, pseudo || null);
    /** @type {SnapshotStyle} */
    const value = {};
    for (const key of styleProperties) value[key] = style[key];
    values.set(pseudo, value);
    return value;
  }
  /**
   * @param {ParentNode} root
   * @param {string} selector
   * @returns {Element[]}
   */
  query(root, selector) {
    let values = this.queries.get(root);
    if (!values) this.queries.set(root, (values = new Map()));
    if (values.has(selector)) {
      this.stats.queryHits++;
      return /** @type {Element[]} */ (values.get(selector));
    }
    this.stats.queries++;
    const result = [...root.querySelectorAll(selector)];
    values.set(selector, result);
    return result;
  }
}

// One cache per synchronous render pass; event/resize passes get fresh geometry.
export class PaintDiscoverySession {
  constructor() {
    /** @type {WeakMap<object, Map<string, any>>} */
    this.plans = new WeakMap();
    /** @type {boolean | undefined} */
    this.disposed;
    /** @type {PaintSnapshot[] | undefined} */
    this.passes;
    /** @type {PaintSnapshot | null | undefined} */
    this.snapshot;
    /** @type {PaintSnapshot["stats"] | null | undefined} */
    this.lastStats;
  }
  invalidate() {
    this.plans = new WeakMap();
  }
  /**
   * @template T
   * @param {object} root
   * @param {string} target
   * @param {() => T} discover
   * @returns {T}
   */
  plan(root, target, discover) {
    if (this.disposed) return /** @type {T} */ (/** @type {unknown} */ ([]));
    let targets = this.plans.get(root);
    if (!targets) this.plans.set(root, (targets = new Map()));
    if (!targets.has(target)) {
      if (this.snapshot) this.snapshot.stats.planMisses++;
      targets.set(target, discover());
    } else if (this.snapshot) this.snapshot.stats.planHits++;
    return targets.get(target);
  }
  beginPass() {
    if (this.disposed) return () => {};
    const passes = (this.passes ||= []);
    const current = new PaintSnapshot();
    passes.push(current);
    this.snapshot = current;
    let finished = false;
    return () => {
      if (finished || this.disposed) return;
      finished = true;
      this.lastStats = { ...current.stats };
      const live = /** @type {PaintSnapshot[]} */ (this.passes);
      live.splice(live.indexOf(current), 1);
      this.snapshot = live.at(-1) || null;
    };
  }
  dispose() {
    this.disposed = true;
    this.passes = [];
    this.snapshot = null;
    this.lastStats = null;
    this.invalidate();
  }
}

/**
 * @param {ParentNode} root
 * @param {Map<Element, { clearImage?: boolean }>} [retained]
 * @param {CompatibilityProfile} [profile]
 * @param {PaintSnapshot} [snapshot]
 * @returns {DiscoveryContext}
 */
export function discoveryContext(
  root,
  retained = new Map(),
  profile = defaultCompatibility,
  snapshot = new PaintSnapshot(),
) {
  const extra = profile.protect.length ? "," + profile.protect.join(",") : "";
  return {
    root,
    retained,
    profile,
    snapshot,
    boundary: boundaryOf(paintOf(profile)) + extra,
    active: new Map(),
  };
}
/**
 * @param {Element} el
 * @param {DiscoveryContext} ctx
 */
function visible(el, ctx, allowHidden = false) {
  // The decorative backing may be aria-hidden. It must never make a hidden
  // child eligible for the normal walk. Each discovery owns its own cache.
  if (allowHidden) return !el.closest(ctx.boundary) && displayed(el, ctx);
  let result = ctx.active.get(el);
  if (result === undefined) {
    result = !el.closest(ctx.boundary) && !el.closest(inactiveSelector) && displayed(el, ctx);
    ctx.active.set(el, result);
  }
  return result;
}
/** @param {Element} el @param {DiscoveryContext} ctx */
function displayed(el, ctx) {
  if (!el.isConnected) return false;
  const r = ctx.snapshot.rect(el);
  if (r.width <= 0 || r.height <= 0) return false;
  const s = ctx.snapshot.style(el);
  return (
    s.display !== "none" &&
    s.visibility !== "hidden" &&
    s.visibility !== "collapse" &&
    (!s.opacity || Number(s.opacity) !== 0)
  );
}
/**
 * @param {DOMRect} rect
 * @param {DOMRect} bounds
 */
export function coversPane(rect, bounds, coverage = 0.85, tolerance = 0.08, limit = 1 + tolerance) {
  return (
    rect.width >= bounds.width * coverage &&
    rect.height >= bounds.height * coverage &&
    rect.width <= bounds.width * limit &&
    rect.height <= bounds.height * limit &&
    Math.abs(rect.left - bounds.left) <= bounds.width * tolerance &&
    Math.abs(rect.top - bounds.top) <= bounds.height * tolerance
  );
}

export class ShellSurfaceStrategy {
  /**
   * @param {DiscoveryContext} ctx
   * @returns {SurfacePlan[]}
   */
  discover(ctx) {
    const { profile, snapshot, root } = ctx;
    if (!profile.shell.enabled) return [];
    const selector =
      shellOf(paintOf(profile)) +
      (profile.anchors.length ? "," + profile.anchors.join(",") : "");
    const anchors = new Set([
      ...snapshot.query(root, selector),
      ...(ctx.pageRoots ?? featurePageContentRoots(root)),
    ]);
    const rootElement = /** @type {Element} */ (root);
    if (rootElement.matches?.(selector)) anchors.add(rootElement);
    /** @type {Set<Element>} */
    const result = new Set();
    let visited = 0;
    for (const anchor of anchors) {
      if (visited >= profile.shell.maxNodes) break;
      if (!visible(anchor, ctx)) continue;
      const bounds = snapshot.rect(anchor);
      if (bounds.width < 180 || bounds.height < 180) continue;
      const queue = [{ element: anchor, depth: 0 }];
      while (queue.length && visited < profile.shell.maxNodes) {
        const { element, depth } = /** @type {{ element: Element, depth: number }} */ (queue.shift());
        visited++;
        if (!visible(element, ctx)) continue;
        result.add(element);
        if (depth >= profile.shell.maxDepth) continue;
        /** @type {Element[]} */
        const candidates = [];
        for (const child of element.children) {
          if (child.closest(ctx.boundary) || child.closest(inactiveSelector))
            continue;
          const style = snapshot.style(child);
          if (
            style.display === "none" ||
            style.visibility === "hidden" ||
            (style.opacity && Number(style.opacity) === 0)
          )
            continue;
          if (style.display === "contents") {
            for (const nested of child.children)
              if (
                nested.matches('div,section,main,aside,[role="main"]') &&
                coversPane(
                  snapshot.rect(nested),
                  bounds,
                  profile.shell.minCoverage,
                )
              )
                candidates.push(nested);
          } else if (
            child.matches('div,section,main,aside,[role="main"]') &&
            coversPane(snapshot.rect(child), bounds, profile.shell.minCoverage)
          )
            candidates.push(child);
        }
        // Multiple live branches may be overlapping previews or popovers. Only
        // a single unambiguous wrapper is safe; semantic anchors start separately.
        if (candidates.length === 1)
          queue.push({ element: candidates[0], depth: depth + 1 });
      }
    }
    snapshot.stats.visited += visited;
    return [...result].map((element) => ({
      element,
      clearImage: false,
      reason: "pane-wrapper",
    }));
  }
}

export class PseudoBackdropStrategy {
  // Some builds put the backing beside the active page, outside the pane.
  // Do not guess across workspaces, inside content or between overlapping layers.
  /** @param {Element} main @param {DiscoveryContext} ctx @returns {SurfacePlan | undefined} */
  workspaceBackdrop(main, ctx) {
    const paint = paintOf(ctx.profile);
    const parent = main.closest(paint.workspace);
    if (!ctx.profile.pseudo.enabled || !parent || parent.children.length > 32 || !visible(main, ctx)) return;
    const { snapshot } = ctx, bounds = snapshot.rect(main);
    let match;
    // Only descend through layout-only groups or the active pane's own
    // ancestors. A partial scan cannot establish uniqueness across wrappers.
    const siblings = [...parent.children];
    for (const el of siblings) {
      if (!el.matches("div") || el.matches("[role],[hidden],[inert],[tabindex]")) continue;
      if (el.children.length) {
        if (el === main || el.matches(paint.workspace) || el.matches(inactiveSelector) ||
            (!el.contains(main) && snapshot.style(el).display !== "contents") ||
            el.closest(ctx.boundary)) continue;
        if (siblings.length + el.children.length > 32) return;
        siblings.push(...el.children);
        continue;
      }
      if (!el.matches('[aria-hidden="true"]') || el.textContent?.trim() || !visible(el, ctx, true)) continue;
      const retained = ctx.retained.has(el);
      const tolerance = retained ? 0.05 : 0.02;
      if (!coversPane(snapshot.rect(el), bounds, 1 - tolerance, tolerance)) continue;
      const s = snapshot.style(el);
      if (s.position !== "absolute" || s.pointerEvents !== "none" || Number(s.zIndex) > 0) continue;
      const pseudoBackdrops = this.discover(el, ctx, true);
      // A pass after we cleared a flat fill sees our own transparent override.
      const filled = retained || s.backgroundColor &&
        !/^(?:transparent|(?:rgba\([^,]+,[^,]+,[^,]+,|.*\/)\s*0(?:\.0+)?%?\))$/.test(s.backgroundColor);
      if (!pseudoBackdrops.length && !filled) continue;
      if (el.matches(paint.surfaceBacking)) return;
      // A flat fill without a pseudo-element needs independent evidence that
      // the host itself sits behind the page. Never remove an image or border.
      if (!pseudoBackdrops.length && !(Number(s.zIndex) < 0)) continue;
      if (match) return;
      match = { element: el, clearImage: false, pseudoBackdrops };
    }
    return match;
  }
  /**
   * @param {DiscoveryContext} ctx
   * @returns {SurfacePlan[]}
   */
  discoverPaneBackdrops(ctx) {
    /** @type {SurfacePlan[]} */
    const plans = [];
    if (!ctx.profile.pseudo.enabled) return plans;
    const shell = shellOf(paintOf(ctx.profile));
    const anchors = [...ctx.snapshot.query(ctx.root, shell)];
    const rootElement = /** @type {Element} */ (ctx.root);
    if (rootElement.matches?.(shell)) anchors.push(rootElement);
    let remaining = 32;
    for (const anchor of anchors) {
      if (!visible(anchor, ctx)) continue;
      const bounds = ctx.snapshot.rect(anchor);
      for (const element of anchor.children) {
        if (--remaining < 0) return plans;
        if (
          !visible(element, ctx) ||
          !coversPane(
            ctx.snapshot.rect(element),
            bounds,
            ctx.profile.pseudo.minCoverage,
          )
        )
          continue;
        const pseudoBackdrops = this.discover(element, ctx);
        if (pseudoBackdrops.length)
          plans.push({
            element,
            clearImage: false,
            pseudoOnly: true,
            pseudoBackdrops,
          });
      }
    }
    return plans;
  }
  /**
   * @param {Element} element
   * @param {DiscoveryContext} ctx
   * @returns {string[]}
   */
  discover(element, ctx, backing = element.matches(paintOf(ctx.profile).surfaceBacking)) {
    if (!ctx.profile.pseudo.enabled) return [];
    // Codex's pane backing is hidden from accessibility, not from paint.
    // Only its empty, non-interactive underlay is disposable. The ::after
    // above the chat carries native chrome and must remain untouched.
    if (!visible(element, ctx, backing) || (backing && element.children.length)) return [];
    const bounds = ctx.snapshot.rect(element);
    if (bounds.width < 180 || bounds.height < 180) return [];
    const parts = [];
    for (const part of backing ? ["before"] : ["before", "after"]) {
      const s = ctx.snapshot.style(element, "::" + part);
      if (
        !s.content ||
        s.content === "none" ||
        s.content === "normal" ||
        !['""', "''"].includes(s.content) ||
        s.display === "none" ||
        s.visibility === "hidden" ||
        (s.opacity && Number(s.opacity) === 0) ||
        !["absolute", "fixed"].includes(s.position)
      )
        continue;
      const z = Number(s.zIndex) || 0;
      if (backing) {
        const host = Number(ctx.snapshot.style(element).zIndex) || 0;
        if (s.pointerEvents !== "none" || host > 0 || z > 0 || (!z && !host)) continue;
      } else if (s.pointerEvents !== "none" && z >= 0) continue;
      /** @type {(value: string, extent: number, start: string, end: string) => number} */
      const size = (value, extent, start, end) => {
        if (value !== "auto") return parseFloat(value);
        const a = parseFloat(start),
          b = parseFloat(end);
        return Number.isFinite(a) && Number.isFinite(b) ? extent - a - b : NaN;
      };
      const width = size(s.width, bounds.width, s.left, s.right),
        height = size(s.height, bounds.height, s.top, s.bottom),
        c = ctx.profile.pseudo.minCoverage;
      if (
        Number.isFinite(width) &&
        Number.isFinite(height) &&
        width >= bounds.width * c &&
        height >= bounds.height * c &&
        width <= bounds.width * 1.08 &&
        height <= bounds.height * 1.08
      )
        parts.push(part);
    }
    return parts;
  }
}

export class ComposerMaskStrategy {
  /**
   * @param {DiscoveryContext} ctx
   * @param {(footer: Element) => boolean} isFooter
   * @returns {SurfacePlan[]}
   */
  discover(ctx, isFooter) {
    if (!ctx.profile.composerMask.enabled) return [];
    /** @type {SurfacePlan[]} */
    const result = [];
    const paint = paintOf(ctx.profile);
    for (const footer of ctx.snapshot.query(ctx.root, paint.threadFooter)) {
      if (!isFooter(footer)) continue;
      const timeline = footer.closest(paint.timelineScroll);
      if (!timeline) continue;
      const bounds = ctx.snapshot.rect(footer),
        fade = ctx.profile.composerMask.maxFadePx;
      for (const element of ctx.snapshot.query(
        timeline,
        '[aria-hidden="true"],.pointer-events-none',
      )) {
        if (
          element === footer ||
          element.tagName !== "DIV" ||
          element.children.length ||
          element.textContent.trim() ||
          !visible(element, ctx, true)
        )
          continue;
        const r = ctx.snapshot.rect(element),
          s = ctx.snapshot.style(element);
        if (
          !["absolute", "fixed"].includes(s.position) ||
          s.pointerEvents !== "none" ||
          r.width < bounds.width * 0.8 ||
          r.width > bounds.width * 1.08 ||
          Math.abs(r.left - bounds.left) > bounds.width * 0.08 ||
          r.height > bounds.height + fade ||
          r.bottom < bounds.top - 2 ||
          r.top > bounds.bottom + 2 ||
          r.top < bounds.top - fade
        )
          continue;
        const gradient =
          gradients.test(s.backgroundImage) ||
          ctx.retained.get(element)?.clearImage === true;
        if (s.backgroundImage !== "none" && !gradient) continue;
        result.push({ element, clearImage: gradient, reason: "composer-mask" });
      }
    }
    return result;
  }
}

/**
 * @param {MutationRecord} record
 * @param {CompatibilityProfile} [profile]
 */
export function compatibilityMutationNeedsDiscovery(
  record,
  profile = defaultCompatibility,
) {
  const paint = paintOf(profile);
  const boundary = boundaryOf(paint);
  if (
    record.type !== "childList" ||
    record.target.nodeType !== 1 ||
    /** @type {Element} */ (record.target).closest(boundary)
  )
    return false;
  const timeline = /** @type {Element} */ (record.target).closest(paint.timelineScroll);
  for (const node of /** @type {NodeListOf<Element>} */ (record.addedNodes)) {
    if (node.nodeType !== 1 || node.closest(boundary)) continue;
    if (
      profile.anchors.length &&
      (node.matches(profile.anchors.join(",")) ||
        node.querySelector(profile.anchors.join(",")))
    )
      return true;
    if (
      profile.messageAnchors.length &&
      (node.matches(profile.messageAnchors.join(",")) ||
        node.querySelector(profile.messageAnchors.join(",")))
    )
      return true;
    if (
      timeline?.querySelector(paint.threadFooter) &&
      (node.matches('[aria-hidden="true"],.pointer-events-none') ||
        node.querySelector('[aria-hidden="true"],.pointer-events-none'))
    )
      return true;
  }
  return false;
}

/**
 * @param {DiscoveryContext} ctx
 * @returns {SurfacePlan[]}
 */
export function surfaceFixPaintSources(ctx) {
  /** @type {Map<Element, SurfacePlan & { preserveBackground: boolean, clearBorder: boolean, clearShadow: boolean }>} */
  const plans = new Map();
  let remaining = 128;
  const scope = paintOf(ctx.profile).fixScope;
  for (const fix of ctx.profile.surfaceFixes)
    for (const element of ctx.snapshot.query(ctx.root, fix.selector)) {
      if (--remaining < 0) return [...plans.values()];
      if (
        !visible(element, ctx) ||
        !element.closest(scope)
      )
        continue;
      const old = plans.get(element);
      const next = {
        element,
        preserveBackground: !fix.clear.includes("background"),
        clearImage: fix.clear.includes("backgroundImage"),
        clearBorder: fix.clear.includes("border"),
        clearShadow: fix.clear.includes("shadow"),
        reason: "hotfix-paint",
      };
      if (old) {
        next.preserveBackground &&= old.preserveBackground;
        for (const key of /** @type {const} */ (["clearImage", "clearBorder", "clearShadow"]))
          next[key] ||= old[key];
      }
      plans.set(element, next);
    }
  return [...plans.values()];
}
