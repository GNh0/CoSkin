import { defaultCompatibility } from "./app-compatibility.js";
import { featurePageContentRoots } from "./page-surfaces.js";

export const paneSelector =
  '[data-app-shell-focus-area="secondary"],[data-app-shell-focus-area="right-panel"],[data-app-shell-focus-area="bottom-panel"],[data-app-shell-right-panel]';
export const shellSelector =
  '[data-app-shell-focus-area="main"],[data-app-shell-main-surface],main,[role="main"],.messaging-root.messaging-embedded,' +
  paneSelector;
export const paintBoundarySelector =
  '[data-coskin-ui],[data-coskin-decoration],[data-coskin-transition],iframe,webview,[role="dialog"],[role="menu"],[role="listbox"],[role="tooltip"],[popover],[data-message-id],[data-message-author-role],article,pre,canvas,video,input,textarea,button,[contenteditable="true"],.monaco-editor,.cm-editor,[data-summary-panel-variant],[data-codex-cloud-computer],[data-dot-computer-preview],.message-row,.message-surface,.message-bubble,[role="listitem"]';
const inactiveSelector = '[hidden],[aria-hidden="true"],[inert]';
const styleProperties = [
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
];
const gradients = /^(?:repeating-)?(?:linear|radial|conic)-gradient\(/;

export class PaintSnapshot {
  constructor() {
    this.bounds = new WeakMap();
    this.styles = new WeakMap();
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
  rect(el) {
    if (this.bounds.has(el)) {
      this.stats.boundsHits++;
      return this.bounds.get(el);
    }
    this.stats.boundsReads++;
    const value = el.getBoundingClientRect();
    this.bounds.set(el, value);
    return value;
  }
  style(el, pseudo = "") {
    let values = this.styles.get(el);
    if (!values) this.styles.set(el, (values = new Map()));
    if (values.has(pseudo)) {
      this.stats.styleHits++;
      return values.get(pseudo);
    }
    this.stats.styleReads++;
    const view = el.ownerDocument?.defaultView;
    const style = view
      ? view.getComputedStyle(el, pseudo || null)
      : getComputedStyle(el, pseudo || null);
    const value = Object.fromEntries(
      styleProperties.map((key) => [key, style[key]]),
    );
    values.set(pseudo, value);
    return value;
  }
  query(root, selector) {
    let values = this.queries.get(root);
    if (!values) this.queries.set(root, (values = new Map()));
    if (values.has(selector)) {
      this.stats.queryHits++;
      return values.get(selector);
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
    this.plans = new WeakMap();
  }
  invalidate() {
    this.plans = new WeakMap();
  }
  plan(root, target, discover) {
    if (this.disposed) return [];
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
    this.passes ||= [];
    const current = new PaintSnapshot();
    this.passes.push(current);
    this.snapshot = current;
    let finished = false;
    return () => {
      if (finished || this.disposed) return;
      finished = true;
      this.lastStats = { ...current.stats };
      this.passes.splice(this.passes.indexOf(current), 1);
      this.snapshot = this.passes.at(-1) || null;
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
    boundary: paintBoundarySelector + extra,
  };
}
function visible(el, ctx, allowHidden = false) {
  if (
    !el.isConnected ||
    el.closest(ctx.boundary) ||
    (!allowHidden && el.closest(inactiveSelector))
  )
    return false;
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
export function coversPane(rect, bounds, coverage = 0.85) {
  return (
    rect.width >= bounds.width * coverage &&
    rect.height >= bounds.height * coverage &&
    rect.width <= bounds.width * 1.08 &&
    rect.height <= bounds.height * 1.08 &&
    Math.abs(rect.left - bounds.left) <= bounds.width * 0.08 &&
    Math.abs(rect.top - bounds.top) <= bounds.height * 0.08
  );
}

export class ShellSurfaceStrategy {
  discover(ctx) {
    const { profile, snapshot, root } = ctx;
    if (!profile.shell.enabled) return [];
    const selector =
      shellSelector +
      (profile.anchors.length ? "," + profile.anchors.join(",") : "");
    const anchors = new Set([
      ...snapshot.query(root, selector),
      ...featurePageContentRoots(root),
    ]);
    if (root.matches?.(selector)) anchors.add(root);
    const result = new Set();
    let visited = 0;
    for (const anchor of anchors) {
      if (visited >= profile.shell.maxNodes) break;
      if (!visible(anchor, ctx)) continue;
      const bounds = snapshot.rect(anchor);
      if (bounds.width < 180 || bounds.height < 180) continue;
      const queue = [{ element: anchor, depth: 0 }];
      while (queue.length && visited < profile.shell.maxNodes) {
        const { element, depth } = queue.shift();
        visited++;
        if (!visible(element, ctx)) continue;
        result.add(element);
        if (depth >= profile.shell.maxDepth) continue;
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
  discoverPaneBackdrops(ctx) {
    const plans = [];
    if (!ctx.profile.pseudo.enabled) return plans;
    const anchors = [...ctx.snapshot.query(ctx.root, shellSelector)];
    if (ctx.root.matches?.(shellSelector)) anchors.push(ctx.root);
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
  discover(element, ctx) {
    if (!ctx.profile.pseudo.enabled || !visible(element, ctx)) return [];
    const bounds = ctx.snapshot.rect(element);
    if (bounds.width < 180 || bounds.height < 180) return [];
    const parts = [];
    for (const part of ["before", "after"]) {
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
      if (s.pointerEvents !== "none" && !(Number(s.zIndex) < 0)) continue;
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
  discover(ctx, isFooter) {
    if (!ctx.profile.composerMask.enabled) return [];
    const result = [];
    for (const footer of ctx.snapshot.query(
      ctx.root,
      '[data-thread-scroll-footer="true"]',
    )) {
      if (!isFooter(footer)) continue;
      const timeline = footer.closest(
        "[data-app-action-timeline-scroll],.thread-scroll-container",
      );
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

export function compatibilityMutationNeedsDiscovery(
  record,
  profile = defaultCompatibility,
) {
  if (
    record.type !== "childList" ||
    record.target.nodeType !== 1 ||
    record.target.closest(paintBoundarySelector)
  )
    return false;
  const timeline = record.target.closest(
    "[data-app-action-timeline-scroll],.thread-scroll-container",
  );
  for (const node of record.addedNodes) {
    if (node.nodeType !== 1 || node.closest(paintBoundarySelector)) continue;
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
      timeline?.querySelector('[data-thread-scroll-footer="true"]') &&
      (node.matches('[aria-hidden="true"],.pointer-events-none') ||
        node.querySelector('[aria-hidden="true"],.pointer-events-none'))
    )
      return true;
  }
  return false;
}

export function surfaceFixPaintSources(ctx) {
  const plans = new Map();
  let remaining = 128;
  for (const fix of ctx.profile.surfaceFixes)
    for (const element of ctx.snapshot.query(ctx.root, fix.selector)) {
      if (--remaining < 0) return [...plans.values()];
      if (
        !visible(element, ctx) ||
        !element.closest(
          'main,aside,[role="main"],[data-app-shell-main-surface]',
        )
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
        for (const key of ["clearImage", "clearBorder", "clearShadow"])
          next[key] ||= old[key];
      }
      plans.set(element, next);
    }
  return [...plans.values()];
}
