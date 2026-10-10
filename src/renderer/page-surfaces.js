// Native feature pages (Spaces/Sites and review inbox) use the app frame
// instead of the chat's main marker. Keep controls and embedded content intact.
export const featureFrameSelector =
  '[data-app-shell-frame="true"][data-app-shell-page-surface="true"]';
export const featureWorkspaceSelector = '[data-app-shell-workspace-row="true"]';
const protectedSelector =
  '[hidden],[aria-hidden="true"],[data-coskin-ui],[data-coskin-decoration],[data-coskin-transition],iframe,webview,[role="dialog"],[role="menu"],[role="listbox"],[role="tooltip"],[popover],[data-message-id],[data-message-author-role],article,pre,canvas,video,input,textarea,[contenteditable="true"],.monaco-editor,.cm-editor,[data-summary-panel-variant],[data-codex-cloud-computer],[data-dot-computer-preview]';
const layoutSelector =
  "[data-new-slate-layout],[data-app-shell-overlay-page-header]";

function isVisibleContent(element) {
  if (!element.isConnected || element.closest(protectedSelector)) return false;
  if (!element.matches('div,section,main,[role="main"]')) return false;
  if (element.matches("[data-app-shell-left-panel-appearance]")) return false;
  const bounds = element.getBoundingClientRect();
  return bounds.width >= 180 && bounds.height >= 180;
}

export function featurePageContentRoots(root) {
  const workspaces = [...root.querySelectorAll(featureWorkspaceSelector)].slice(
    0,
    32,
  );
  if (root.matches?.(featureWorkspaceSelector)) workspaces.unshift(root);
  const content = new Set();
  for (const workspace of workspaces) {
    if (!workspace.closest(featureFrameSelector)) continue;
    for (const element of workspace.children)
      if (isVisibleContent(element)) content.add(element);
  }
  return [...content];
}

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
  for (const element of root.querySelectorAll('[class~="bg-surface"]')) {
    if (
      !element.isConnected ||
      element.closest(protectedSelector) ||
      !element.matches("div,section,main,header") ||
      !element.closest(featureFrameSelector)
    )
      continue;
    const layout =
      element.closest("[data-new-slate-layout]") ||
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
        element.matches('[class*="_PageSurface_"]') &&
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

export function featurePageMutationNeedsDiscovery(record) {
  if (record.type !== "childList" || record.target.nodeType !== 1) return false;
  if (record.target.closest(protectedSelector)) return false;
  const frame = record.target.closest(featureFrameSelector);
  if (!frame) return false;
  const page = featurePageContentRoots(frame).find((element) =>
    element.contains(record.target),
  );
  if (!page) return false;
  const bounds = record.target.getBoundingClientRect();
  if (bounds.width < 180 || bounds.height < 180) return false;
  return [...record.addedNodes].some(
    (element) =>
      element.nodeType === 1 &&
      element.isConnected &&
      !element.closest(protectedSelector) &&
      element.matches("div,section,main,header") &&
      (element.matches(layoutSelector) ||
        (element.matches('[class~="bg-surface"]') &&
          containedBackdrop(element, bounds))),
  );
}
