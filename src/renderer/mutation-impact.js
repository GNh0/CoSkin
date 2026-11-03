import {
  greetingHeadingSelector,
  greetingMutationNeedsDiscovery,
  homeSuggestionSelector,
  nativeGreetingSelector,
} from "./background-view.js";
import { shellPaintMutationNeedsDiscovery } from "./adapter-paint.js";
import { featurePageMutationNeedsDiscovery } from "./page-surfaces.js";
import { compatibilityMutationNeedsDiscovery } from "./surface-discovery.js";
import { defaultCompatibility } from "./app-compatibility.js";
import { paintBoundarySelector } from "./surface-discovery.js";

const ownedSelector =
  "[data-coskin-ui],[data-coskin-decoration],[data-coskin-transition]";
const discoverySelector = [
  "#root",
  "[data-embedded-frame-host-root]",
  "[data-browser-host-root]",
  "webview,iframe",
  "[data-app-navigation-rail]",
  "[data-sidebar-destination]",
  "[data-app-shell-main-surface]",
  "[data-app-shell-frame]",
  "[data-app-shell-page-surface]",
  "[data-app-shell-workspace-row]",
  "[data-new-slate-layout]",
  "[data-app-shell-overlay-page-header]",
  'main,[role="main"]',
  "[data-start-screen-greeting]",
  "[data-home-empty-state]",
  "h1,h2",
  nativeGreetingSelector,
  homeSuggestionSelector,
  "[data-app-shell-left-panel-appearance]",
  "[data-app-action-sidebar-thread-row]",
  "[data-app-action-sidebar-project-row]",
  "[data-app-action-sidebar-project-list-id]",
  "[data-codex-composer-root]",
  "[data-composer-body]",
  "[data-composer-rail]",
  "[data-thread-scroll-footer]",
  "[data-app-shell-compact-page-gutter]",
  "[data-new-tab-scroll-root]",
  "[data-app-shell-focus-area]",
  "[data-composer-rail-item]",
  "[data-summary-panel-variant]",
  "[data-app-shell-tab-panel-controller]",
  "[data-codex-cloud-computer]",
  "[data-dot-computer-preview]",
  ".messaging-root.messaging-embedded,.message-bubble",
  "[data-file-tree-virtualized]",
  "button[aria-label]",
  "button[title]",
  '[role="dialog"]',
  '[role="tooltip"][data-side="right"]',
  '[role="tooltip"][id]',
].join(",");

export function mutationNeedsDiscovery(
  records,
  profile = defaultCompatibility,
) {
  const owned = (node) => node.nodeType === 1 && !!node.closest(ownedSelector);
  const greetingInSubtree = (node) =>
    greetingMutationNeedsDiscovery({ target: node }) ||
    [...(node.querySelectorAll?.(greetingHeadingSelector) || [])].some(
      (element) => greetingMutationNeedsDiscovery({ target: element }),
    );
  const relevant = (node) =>
    node.nodeType === 1 &&
    !owned(node) &&
    (node.matches(selector) ||
      !!node.querySelector(selector) ||
      greetingInSubtree(node));
  const selector = [
    discoverySelector,
    ...profile.messageAnchors,
    ...profile.surfaceFixes.map((fix) => fix.selector),
  ].join(",");
  return records.some(
    (record) =>
      !owned(record.target) &&
      (record.type === "characterData"
        ? greetingMutationNeedsDiscovery(record)
        : (record.type === "attributes" &&
            (record.attributeName !== "class" ||
              !record.target.closest(paintBoundarySelector))) ||
          greetingMutationNeedsDiscovery(record) ||
          shellPaintMutationNeedsDiscovery(record) ||
          featurePageMutationNeedsDiscovery(record) ||
          compatibilityMutationNeedsDiscovery(record, profile) ||
          (record.target.nodeType === 1 &&
            record.target.matches(
              '[data-thread-scroll-footer],[data-codex-composer-root],[data-composer-body],[data-app-shell-main-surface],[data-app-shell-focus-area="main"],main,[role="main"]',
            )) ||
          [...record.addedNodes, ...record.removedNodes].some(relevant)),
  );
}

const observedAttributes = [
  "class",
  "hidden",
  "aria-hidden",
  "data-composer-surface-variant",
  "data-composer-layout",
  "data-composer-body",
  "data-composer-rail",
  "data-composer-rail-item",
  "aria-selected",
  "aria-current",
  "aria-disabled",
  "disabled",
  "href",
  "data-project-id",
  "data-state",
  "data-app-shell-main-surface",
  "data-app-shell-frame",
  "data-app-shell-page-surface",
  "data-app-shell-workspace-row",
  "data-new-slate-layout",
  "data-app-shell-overlay-page-header",
  "data-app-shell-focus-area",
  "data-codex-cloud-computer",
  "data-dot-computer-preview",
  "data-start-screen-greeting",
  "data-home-empty-state",
  "data-feature",
  "data-home-suggestion-id",
  "aria-describedby",
  "role",
  "data-app-action-sidebar-thread-id",
  "data-app-action-sidebar-thread-selected",
  "data-app-action-sidebar-thread-active",
  "data-app-action-sidebar-project-id",
  "data-app-shell-unified-tab-strip",
  "data-app-shell-header-placement",
  "data-app-shell-active-page",
];
export function discoveryMutationOptions(profile = defaultCompatibility) {
  const attributes = new Set(observedAttributes);
  for (const selector of [
    ...profile.anchors,
    ...profile.protect,
    ...profile.messageAnchors,
    ...profile.surfaceFixes.map((fix) => fix.selector),
  ])
    for (const [, attribute] of selector.matchAll(/\[([a-z][a-z0-9-]*)/g))
      attributes.add(attribute);
  return {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: [...attributes],
  };
}
