// @ts-check
import { featurePageContentRoots, featurePagePaintSources, featureWorkspaceSelector } from "./page-surfaces.js";
import { defaultPaint, ownedSelector, paintOf, protectedFooterSelector } from "./profile-selectors.js";
import { defaultCompatibility } from "./app-compatibility.js";
import {
  ComposerMaskStrategy,
  PseudoBackdropStrategy,
  ShellSurfaceStrategy,
  coversPane,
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
/** @param {PaintHooks} paint */
const composerSelector = (paint) => paint.composerBody + "," + paint.composerRail;
/** @param {PaintHooks} paint */
const shellAnchorSelector = (paint) => paint.mainShell + "," + paint.paneShell;
const contentBoundarySelector = paintBoundarySelector;
/** @param {Element} element @param {DOMRect} bounds */
function coversShell(element, bounds) {
  return coversPane(element.getBoundingClientRect(), bounds, 0.85, 0.08, Infinity);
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
  if (!target.closest(paint.mainMarker) && target.closest(paint.workspace)) {
    // A replacement may be mounted in a layout group outside the main pane.
    // Do not measure the group: display:contents has an empty client rectangle.
    const selector = 'div[aria-hidden="true"]';
    const changes = /** @type {Element[]} */ ([...record.addedNodes, ...record.removedNodes]);
    if (changes.some((node) =>
      node.nodeType === 1 && (node.matches(selector) || node.querySelector(selector)))) return true;
  }
  if (!target.closest(shellAnchorSelector(paint))) return false;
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
  const { snapshot: pass } = context;
  if (target === "summary.surface")
    return [...root.querySelectorAll(paint.summaryHeader)]
      .filter(
        (element) =>
          element.isConnected && !element.closest("[data-coskin-ui]"),
      )
      .map((element) => ({ element, clearImage: false, summaryHeader: true }));
  const composer = target === "composer.surface", app = target === "app.background";
  if (!composer && !app && target !== "main.surface")
    return [];
  /** @type {PaintSource[]} */
  const sources = [];
  const selector = composer
    ? composerSelector(paint)
    : paint.shell +
      "," +
      paint.footer +
      (app ? "," + paint.threadFooter : "");
  for (const element of pass.query(root, selector)) {
    if (
      !element.isConnected ||
      element.closest(ownedSelector) ||
      (!composer && element.closest(contentBoundarySelector))
    )
      continue;
    const rect = pass.rect(element);
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (composer) {
      sources.push({
        element,
        clearImage: false,
        fileTree: element.matches(paint.fileTree),
      });
      continue;
    }
    if (app && element.matches(paint.threadFooter)) {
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
          (app && solidComposerBackdrop(element, paint))) &&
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
      const bounds = main && pass.rect(main);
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
    const rows = pass.query(root, featureWorkspaceSelector);
    context.pageRoots = featurePageContentRoots(root, rows);
    const seen = new Set(sources.map(({ element }) => element));
    for (const element of [
      ...structuralShellPaintSources(root, context),
      ...featurePagePaintSources(root, rows, context.pageRoots),
    ])
      if (!seen.has(element)) {
        seen.add(element);
        sources.push({ element, clearImage: false });
      }
  }
  // The main backing and its top fade are both empty. Only the fade needs
  // its gradient removed. Do not touch text, controls or embedded surfaces.
  if (app) {
    for (const element of pass.query(root, paint.surfaceBacking + "," + paint.surfaceFade)) {
      if (!element.isConnected || element.children.length || element.textContent?.trim() ||
          element.closest(context.boundary)) continue;
      const { width, height } = pass.rect(element);
      if (width <= 0 || height <= 0) continue;
      const fade = element.matches(paint.surfaceFade);
      if (!fade && Number(pass.style(element).zIndex) > 0) continue;
      sources.push({ element, clearImage: fade });
    }
    // A profile header can use an unmarked gradient band. Preserve the avatar and name.
    for (const main of pass.query(root, paint.mainMarker)) {
      const bounds = pass.rect(main);
      if (bounds.width < 180 || bounds.height < 180) continue;
      const underlay = pseudoStrategy.workspaceBackdrop(main, context);
      if (underlay) sources.push(underlay);
      for (const element of main.querySelectorAll(paint.gradientBand)) {
        if (
          !element.isConnected ||
          element.matches(paint.surfaceFade) ||
          element.closest(contentBoundarySelector)
        )
          continue;
        const rect = pass.rect(element);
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
    for (const element of root.querySelectorAll(paint.titlebar)) {
      if (
        !element.isConnected ||
        element.closest("[data-coskin-ui],[data-coskin-decoration]")
      )
        continue;
      const rect = pass.rect(element);
      if (rect.width <= 0 || rect.height <= 0) continue;
      // Codex 26.1209 also marks each pane's header as a titlebar. Only the
      // window's own top bar keeps the readable chrome fill; pane headers sit
      // over the wallpaper, so they are cleared and only their text is tuned.
      if (rect.top > 4) sources.push({ element, clearImage: false, chromeText: true });
      else sources.push({ element, clearImage: false, chromeHeader: true });
    }
  }
  const plans = new Map(sources.map((source) => [source.element, source]));
  if (!composer)
    for (const source of maskStrategy.discover(context, (/** @type {Element} */ footer) =>
      nativeComposerFooter(footer, paint),
    )) {
      if (!app && !source.clearImage) continue;
      const old = plans.get(source.element);
      plans.set(source.element, {
        ...old,
        ...source,
        clearImage: !!(old?.clearImage || source.clearImage),
      });
    }
  for (const source of plans.values())
    source.pseudoBackdrops ??= pseudoStrategy.discover(source.element, context);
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
