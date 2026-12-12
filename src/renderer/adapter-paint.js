// @ts-check
import { featurePagePaintSources } from "./page-surfaces.js";
import { defaultCompatibility } from "./app-compatibility.js";
import {
  ComposerMaskStrategy,
  PseudoBackdropStrategy,
  ShellSurfaceStrategy,
  discoveryContext,
  paintBoundarySelector,
  surfaceFixPaintSources,
} from "./surface-discovery.js";
const shellStrategy = new ShellSurfaceStrategy();
const pseudoStrategy = new PseudoBackdropStrategy();
const maskStrategy = new ComposerMaskStrategy();

/**
 * One element a paint target clears so the theme shows through it.
 * @typedef {object} PaintSource
 * @property {Element} element
 * @property {boolean} clearImage
 * @property {boolean} [summaryHeader]
 * @property {boolean} [fileTree]
 * @property {boolean} [panelBackdrop]
 * @property {boolean} [chromeText]
 * @property {boolean} [chromeHeader]
 * @property {boolean} [preserveBackground]
 * @property {boolean} [clearBorder]
 * @property {boolean} [clearShadow]
 * @property {boolean} [pseudoOnly]
 * @property {string[]} [pseudoBackdrops]
 * @property {string} [reason]
 */
/** @typedef {typeof defaultCompatibility} CompatibilityProfile */
/** @typedef {CompatibilityProfile["paint"]} PaintHooks */

// Codex paint hooks come from the app profile's "paint" section; code owns
// the boundaries. External webviews and editor content are excluded.
const defaultPaint = defaultCompatibility.paint;
/** @param {{ paint?: PaintHooks } | null | undefined} profile */
const paintOf = (profile) => profile?.paint || defaultPaint;
/** @param {PaintHooks} paint */
const composerSelector = (paint) => paint.composerBody + "," + paint.composerRail;
/** @param {PaintHooks} paint */
const shellAnchorSelector = (paint) => paint.mainShell + "," + paint.paneShell;
const protectedFooterSelector =
  '[data-coskin-ui],[data-coskin-decoration],[data-coskin-transition],iframe,webview,[role="dialog"],[role="menu"],[role="listbox"],[role="tooltip"],[popover]';
const contentBoundarySelector = paintBoundarySelector;
export const surfaceBackingSelector = defaultPaint.surfaceBacking;
export const surfaceFadeSelector = defaultPaint.surfaceFade;

/** @param {Element} element @param {DOMRect} bounds */
function coversShell(element, bounds) {
  const rect = element.getBoundingClientRect();
  return (
    rect.width >= bounds.width * 0.85 &&
    rect.height >= bounds.height * 0.85 &&
    Math.abs(rect.left - bounds.left) <= bounds.width * 0.08 &&
    Math.abs(rect.top - bounds.top) <= bounds.height * 0.08
  );
}

/**
 * @param {MutationRecord} record
 * @param {PaintHooks} [paint]
 */
export function shellPaintMutationNeedsDiscovery(record, paint = defaultPaint) {
  const target = /** @type {Element} */ (record.target);
  if (
    record.type !== "childList" ||
    target.nodeType !== 1 ||
    target.closest(contentBoundarySelector)
  )
    return false;
  const anchor = target.closest(shellAnchorSelector(paint));
  if (!anchor) return false;
  const bounds = target.getBoundingClientRect();
  if (bounds.width < 180 || bounds.height < 180) return false;
  return [.../** @type {NodeListOf<Element>} */ (record.addedNodes)].some(
    (element) =>
      element.nodeType === 1 &&
      element.isConnected &&
      !element.closest(contentBoundarySelector) &&
      element.matches('div,section,main,[role="main"]') &&
      coversShell(element, bounds),
  );
}

// New pages can add opaque structural wrappers without a page-specific route.
// Follow bounded full-area shell branches per pane. Message cards, editor content and
// embedded computer/browser surfaces keep their native paint.
/**
 * @param {Element} root
 * @param {ReturnType<typeof discoveryContext>} [context]
 * @returns {Element[]}
 */
export function structuralShellPaintSources(
  root,
  context = discoveryContext(root),
) {
  const paint = paintOf(context.profile);
  /** @type {Set<Element>} */
  const result = new Set(
    shellStrategy.discover(context).map((source) => source.element),
  );
  // A computer tab can split into overlapping full-area shell branches. The
  // unique-child walk deliberately stops there. Follow the known computer
  // surface's ancestors instead, never its preview or controls, and stay
  // inside the native pane with the same full-area geometry requirement.
  for (const computer of [
    ...root.querySelectorAll(paint.computer),
  ].slice(0, 32)) {
    const pane = computer.closest(paint.paneShell);
    if (!pane?.isConnected || pane.closest(contentBoundarySelector)) continue;
    const bounds = pane.getBoundingClientRect();
    if (bounds.width < 180 || bounds.height < 180) continue;
    let parent = computer.parentElement;
    for (let depth = 0; parent && parent !== pane && depth < 16; depth++) {
      if (parent.closest(contentBoundarySelector)) break;
      if (
        parent.matches('div,section,main,[role="main"]') &&
        coversShell(parent, bounds)
      )
        result.add(parent);
      parent = parent.parentElement;
    }
  }
  return [...result];
}

/**
 * @param {Element | null | undefined} footer
 * @param {PaintHooks} [paint]
 */
function nativeComposerFooter(footer, paint = defaultPaint) {
  if (
    !footer?.matches(paint.threadFooter) ||
    !footer.closest(paint.timeline) ||
    footer.closest(protectedFooterSelector)
  )
    return false;
  const style = getComputedStyle(footer);
  return (
    style.position === "absolute" &&
    style.pointerEvents === "none" &&
    [...footer.children].some((child) => {
      if (!child.matches(paint.footerObstacle)) return false;
      const body = child.querySelector(paint.composerBody);
      return body && !body.closest(protectedFooterSelector);
    })
  );
}

/** @param {Element} element @param {PaintHooks} paint */
function solidComposerBackdrop(element, paint) {
  return (
    nativeComposerFooter(element.parentElement, paint) &&
    element.tagName === "DIV" &&
    !element.children.length &&
    !element.textContent.trim() &&
    !element.closest(protectedFooterSelector)
  );
}

/**
 * @param {string} target
 * @param {Element} root
 * @param {Map<Element, PaintSource>} [retained] the previous pass's sources
 * @param {CompatibilityProfile} [profile]
 * @param {import("./surface-discovery.js").PaintSnapshot} [snapshot]
 * @returns {PaintSource[]}
 */
export function discoverPaintSources(
  target,
  root,
  retained = new Map(),
  profile = defaultCompatibility,
  snapshot,
) {
  const context = discoveryContext(root, retained, profile, snapshot);
  const paint = paintOf(profile);
  if (target === "summary.surface")
    return [...root.querySelectorAll(paint.summaryHeader)]
      .filter(
        (element) =>
          element.isConnected && !element.closest("[data-coskin-ui]"),
      )
      .map((element) => ({ element, clearImage: false, summaryHeader: true }));
  const composer = target === "composer.surface";
  if (!composer && target !== "app.background" && target !== "main.surface")
    return [];
  /** @type {PaintSource[]} */
  const sources = [];
  const selector = composer
    ? composerSelector(paint)
    : paint.shell +
      "," +
      paint.footer +
      (target === "app.background" ? "," + paint.threadFooter : "");
  for (const element of context.snapshot.query(root, selector)) {
    if (
      !element.isConnected ||
      element.closest(
        "[data-coskin-ui],[data-coskin-decoration],[data-coskin-transition]",
      ) ||
      (!composer && element.closest(contentBoundarySelector))
    )
      continue;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (composer) {
      sources.push({
        element,
        clearImage: false,
        fileTree: element.matches(paint.fileTree),
      });
      continue;
    }
    if (target === "app.background" && element.matches(paint.threadFooter)) {
      // Focus mode can paint the footer itself. Its interactive sibling keeps
      // its own input/button paint; only this structural wrapper is cleared.
      if (nativeComposerFooter(element, paint))
        sources.push({ element, clearImage: false });
      continue;
    }
    if (element.matches(paint.footer)) {
      const style = getComputedStyle(element);
      const gradient =
        style.backgroundImage.startsWith("linear-gradient(") ||
        retained.get(element)?.clearImage === true;
      if (
        style.pointerEvents === "none" &&
        style.position === "absolute" &&
        (gradient ||
          (target === "app.background" && solidComposerBackdrop(element, paint))) &&
        !element.querySelector('button,input,textarea,[contenteditable="true"]')
      )
        sources.push({ element, clearImage: gradient });
      continue;
    }
    if (
      (element.parentElement?.matches(paint.mainFocus) ||
        element.matches(paint.surfaceClass)) &&
      !element.matches(paint.shellExempt)
    ) {
      const main =
        element.closest(paint.mainMarker) || element.closest(paint.mainFocus);
      const bounds = main?.getBoundingClientRect();
      if (
        !bounds ||
        rect.width * rect.height < bounds.width * bounds.height * 0.8
      )
        continue;
    }
    sources.push({
      element,
      clearImage: false,
      panelBackdrop:
        !!element.closest(paint.paneShell) &&
        element.matches(paint.pageGutter),
      fileTree: element.matches(paint.fileTree),
    });
  }
  if (!composer) {
    const seen = new Set(sources.map(({ element }) => element));
    for (const element of [
      ...structuralShellPaintSources(root, context),
      ...featurePagePaintSources(root),
    ])
      if (!seen.has(element)) {
        seen.add(element);
        sources.push({ element, clearImage: false });
      }
  }
  // Codex 26.1209 paints an opaque, pointer-events-none backing behind the main
  // pane. It holds no content, so clearing it reveals the app background.
  if (target === "app.background")
    for (const element of root.querySelectorAll(paint.surfaceBacking)) {
      if (
        !element.isConnected ||
        element.closest("[data-coskin-ui],[data-coskin-decoration]") ||
        element.children.length
      )
        continue;
      const rect = element.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0)
        sources.push({ element, clearImage: false });
    }
  // Its header fade is a light gradient image that reads as a white band over
  // a wallpaper; clear the image as well as the color.
  if (target === "app.background")
    for (const element of root.querySelectorAll(paint.surfaceFade)) {
      if (
        !element.isConnected ||
        element.closest("[data-coskin-ui],[data-coskin-decoration]") ||
        element.children.length
      )
        continue;
      const rect = element.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0)
        sources.push({ element, clearImage: true });
    }
  // A thread with a profile (pet) header paints the same light fade without the
  // data-app-shell-fade marker: an unmarked, click-through gradient band
  // spanning the top of the main surface. Only its image and color are cleared;
  // the avatar and name inside it keep their own paint.
  if (target === "app.background")
    for (const main of root.querySelectorAll(paint.mainMarker)) {
      const bounds = main.getBoundingClientRect();
      if (bounds.width < 180 || bounds.height < 180) continue;
      for (const element of main.querySelectorAll(paint.gradientBand)) {
        if (
          !element.isConnected ||
          element.matches(paint.surfaceFade) ||
          element.closest(contentBoundarySelector)
        )
          continue;
        const rect = element.getBoundingClientRect();
        if (
          rect.width < bounds.width * 0.6 ||
          rect.height <= 0 ||
          rect.height > 320 ||
          rect.top - bounds.top > 120
        )
          continue;
        if (
          !getComputedStyle(element).backgroundImage.startsWith("linear-gradient(") &&
          retained.get(element)?.clearImage !== true
        )
          continue;
        sources.push({ element, clearImage: true });
      }
    }
  if (target === "app.background")
    for (const element of root.querySelectorAll(paint.titlebar)) {
      if (
        !element.isConnected ||
        element.closest("[data-coskin-ui],[data-coskin-decoration]")
      )
        continue;
      const rect = element.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      // Codex 26.1209 also marks each pane's header as a titlebar. Only the
      // window's own top bar keeps the readable chrome fill; pane headers sit
      // over the wallpaper, so they are cleared and only their text is tuned.
      if (rect.top > 4) sources.push({ element, clearImage: false, chromeText: true });
      else sources.push({ element, clearImage: false, chromeHeader: true });
    }
  const plans = new Map(sources.map((source) => [source.element, source]));
  if (!composer)
    for (const source of maskStrategy.discover(context, (/** @type {Element} */ footer) =>
      nativeComposerFooter(footer, paint),
    )) {
      if (target !== "app.background" && !source.clearImage) continue;
      const old = plans.get(source.element);
      plans.set(source.element, {
        ...old,
        ...source,
        clearImage: !!(old?.clearImage || source.clearImage),
      });
    }
  for (const source of plans.values())
    source.pseudoBackdrops = pseudoStrategy.discover(source.element, context);
  if (!composer)
    for (const source of pseudoStrategy.discoverPaneBackdrops(context))
      if (!plans.has(source.element)) plans.set(source.element, source);
  if (!composer)
    for (const source of surfaceFixPaintSources(context)) {
      const old = plans.get(source.element);
      plans.set(source.element, {
        ...old,
        ...source,
        preserveBackground: old
          ? !!old.preserveBackground
          : source.preserveBackground,
        clearImage: !!(old?.clearImage || source.clearImage),
      });
    }
  return [...plans.values()].filter(
    (source) =>
      !profile.protect.length ||
      !source.element.closest(profile.protect.join(",")),
  );
}
