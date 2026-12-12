// @ts-check
import { defaultPaint as paint, selectors } from "./profile-selectors.js";

// Native feature pages (Spaces/Sites and review inbox) use the app frame
// instead of the chat's main marker. Keep controls and embedded content intact.
// The Codex hooks come from the app profile ("paint" section).
export const featureFrameSelector = paint.featureFrame;
export const featureWorkspaceSelector = paint.workspaceRow;
const protectedSelector = selectors(
  '[hidden],[aria-hidden="true"],[data-coskin-ui],[data-coskin-decoration],[data-coskin-transition],iframe,webview,[role="dialog"],[role="menu"],[role="listbox"],[role="tooltip"],[popover],article,pre,canvas,video,input,textarea,[contenteditable="true"],.monaco-editor,.cm-editor',
  paint.pageProtect,
);
const layoutSelector = paint.pageLayout;

/** @param {Element} element */
function isVisibleContent(element) {
  if (!element.isConnected || element.closest(protectedSelector)) return false;
  if (!element.matches('div,section,main,[role="main"]')) return false;
  if (element.matches(paint.sidebarPanel)) return false;
  const bounds = element.getBoundingClientRect();
  return bounds.width >= 180 && bounds.height >= 180;
}

/**
 * @param {ParentNode} root
 * @returns {Element[]}
 */
export function featurePageContentRoots(root) {
  const workspaces = [...root.querySelectorAll(featureWorkspaceSelector)].slice(
    0,
    32,
  );
  const rootElement = /** @type {Element} */ (root);
  if (rootElement.matches?.(featureWorkspaceSelector)) workspaces.unshift(rootElement);
  /** @type {Set<Element>} */
  const content = new Set();
  for (const workspace of workspaces) {
    if (!workspace.closest(featureFrameSelector)) continue;
    for (const element of workspace.children)
      if (isVisibleContent(element)) content.add(element);
  }
  return [...content];
}

/**
 * @param {Element} element
 * @param {DOMRect} bounds
 */
function containedBackdrop(element, bounds) {
  const rect = element.getBoundingClientRect();
  return (
    rect.width >= bounds.width * 0.8 &&
    rect.height >= bounds.height * 0.6 &&
    rect.left >= bounds.left - 2 &&
    rect.top >= bounds.top - 2 &&
    rect.right <= bounds.right + 2 &&
    rect.bottom <= bounds.bottom + 2
  );
}

/**
 * @param {ParentNode} root
 * @returns {Element[]}
 */
export function featurePagePaintSources(root) {
  const result = new Set(featurePageContentRoots(root));
  for (const element of root.querySelectorAll(layoutSelector)) {
    if (
      element.isConnected &&
      element.closest(featureFrameSelector) &&
      !element.closest(protectedSelector)
    ) {
      const bounds = element.getBoundingClientRect();
      if (bounds.width > 0 && bounds.height > 0) result.add(element);
    }
  }
  for (const element of root.querySelectorAll(paint.pageSurfaceClass)) {
    if (
      !element.isConnected ||
      element.closest(protectedSelector) ||
      !element.matches("div,section,main,header") ||
      !element.closest(featureFrameSelector)
    )
      continue;
    const layout =
      element.closest(paint.slateLayout) ||
      [...result].find((page) => page.contains(element));
    if (layout && containedBackdrop(element, layout.getBoundingClientRect()))
      result.add(element);
  }
  // The shell's noninteractive background is aria-hidden; it is paint, not
  // a cached page. Do not use it as a main theme target.
  for (const workspace of root.querySelectorAll(featureWorkspaceSelector)) {
    if (!workspace.isConnected || !workspace.closest(featureFrameSelector))
      continue;
    for (const element of workspace.children) {
      if (
        element.matches(paint.pageBackdrop) &&
        element.getAttribute("aria-hidden") === "true" &&
        !element.closest("[hidden],[data-coskin-ui],iframe,webview")
      ) {
        const bounds = element.getBoundingClientRect();
        if (bounds.width > 0 && bounds.height > 0) result.add(element);
      }
    }
  }
  return [...result];
}

/** @param {MutationRecord} record */
export function featurePageMutationNeedsDiscovery(record) {
  if (record.type !== "childList" || record.target.nodeType !== 1) return false;
  const target = /** @type {Element} */ (record.target);
  if (target.closest(protectedSelector)) return false;
  const frame = target.closest(featureFrameSelector);
  if (!frame) return false;
  const page = featurePageContentRoots(frame).find((element) =>
    element.contains(target),
  );
  if (!page) return false;
  const bounds = target.getBoundingClientRect();
  if (bounds.width < 180 || bounds.height < 180) return false;
  return /** @type {Element[]} */ ([...record.addedNodes]).some(
    (element) =>
      element.nodeType === 1 &&
      element.isConnected &&
      !element.closest(protectedSelector) &&
      element.matches("div,section,main,header") &&
      (element.matches(layoutSelector) ||
        (element.matches(paint.pageSurfaceClass) &&
          containedBackdrop(element, bounds))),
  );
}
