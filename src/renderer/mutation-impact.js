// @ts-check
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
import { paintOf } from "./profile-selectors.js";

const ownedSelector =
  "[data-coskin-ui],[data-coskin-decoration],[data-coskin-transition]";
// Generic structure; the Codex markers worth a rediscovery come from the app
// profile ("paint.discoveryMarkers"), together with the greeting hooks.
const genericDiscovery = [
  "#root",
  "webview,iframe",
  'main,[role="main"]',
  "h1,h2",
  "button[aria-label]",
  "button[title]",
  '[role="dialog"]',
  '[role="tooltip"][id]',
];
/** @typedef {import("./app-compatibility.js").CompatibilityProfile} CompatibilityProfile */
/** @type {WeakMap<import("./app-profiles.js").ProfilePaint, { discovery: string, content: string, self: string }>} */
const composedSelectors = new WeakMap();
/** @param {import("./app-profiles.js").ProfilePaint} paint */
function compose(paint) {
  let value = composedSelectors.get(paint);
  if (!value)
    composedSelectors.set(
      paint,
      (value = {
        discovery: [
          ...genericDiscovery,
          ...paint.discoveryMarkers,
          nativeGreetingSelector,
          homeSuggestionSelector,
        ].join(","),
        // Inside these, added or removed nodes are message or editor content
        // (streamed markdown, copy buttons, headings); discovery only cares
        // that the container itself appeared, which is a mutation of its parent.
        content: [
          'article,pre,.monaco-editor,.cm-editor,[contenteditable="true"],textarea,canvas,video,iframe,webview',
          paint.contentMarkers,
        ].join(","),
        self: [paint.discoverySelf, 'main,[role="main"]'].join(","),
      }),
    );
  return value;
}
/** @type {WeakMap<CompatibilityProfile, string>} */
const selectors = new WeakMap();
/** @param {CompatibilityProfile} profile */
const selectorFor = (profile) => {
  let selector = selectors.get(profile);
  if (!selector) {
    selector = [
      compose(paintOf(profile)).discovery,
      ...profile.messageAnchors,
      ...profile.surfaceFixes.map((fix) => fix.selector),
      // Hotfix locators for profile targets (markers only, see app-compatibility).
      ...(profile.targetSelectors || []),
    ].join(",");
    selectors.set(profile, selector);
  }
  return selector;
};
/**
 * @param {MutationRecord} record
 * @param {string} content
 */
const insideContent = (record, content) => {
  const element = /** @type {Element | null} */ (
    record.target.nodeType === 1 ? record.target : record.target.parentElement);
  return !!element?.closest(content);
};

// Accessible names change often (tooltips, toggles); they matter only on the
// elements a profile step compares them on.
const nameAttributes = new Set(["aria-label", "title"]);
/**
 * @param {MutationRecord} record
 * @param {CompatibilityProfile} profile
 */
const attributeNeedsDiscovery = (record, profile) => {
  const target = /** @type {Element} */ (record.target);
  const name = /** @type {string} */ (record.attributeName);
  if (name === "class") return !target.closest(paintBoundarySelector);
  if (nameAttributes.has(name))
    return !!profile.nameScope && !!target.matches?.(profile.nameScope);
  return true;
};

/**
 * @param {readonly MutationRecord[]} records
 * @param {CompatibilityProfile} [profile]
 */
export function mutationNeedsDiscovery(
  records,
  profile = defaultCompatibility,
) {
  /** @param {Node} node */
  const owned = (node) => node.nodeType === 1 && !!(/** @type {Element} */ (node)).closest(ownedSelector);
  // The greeting check reads only `target`; a subtree probe passes just that.
  /** @param {Node} target */
  const targetRecord = (target) => /** @type {MutationRecord} */ (/** @type {unknown} */ ({ target }));
  /** @param {Element} node */
  const greetingInSubtree = (node) =>
    greetingMutationNeedsDiscovery(targetRecord(node)) ||
    [...(node.querySelectorAll?.(greetingHeadingSelector) || [])].some(
      (element) => greetingMutationNeedsDiscovery(targetRecord(element)),
    );
  /** @param {Node} node */
  const relevant = (node) =>
    node.nodeType === 1 &&
    !owned(node) &&
    ((/** @type {Element} */ (node)).matches(selector) ||
      !!(/** @type {Element} */ (node)).querySelector(selector) ||
      greetingInSubtree(/** @type {Element} */ (node)));
  const selector = selectorFor(profile);
  const composed = compose(paintOf(profile));
  return records.some(
    (record) =>
      !owned(record.target) &&
      (record.type === "characterData"
        ? greetingMutationNeedsDiscovery(record)
        : (record.type === "attributes" && attributeNeedsDiscovery(record, profile)) ||
          greetingMutationNeedsDiscovery(record) ||
          shellPaintMutationNeedsDiscovery(record, paintOf(profile)) ||
          featurePageMutationNeedsDiscovery(record) ||
          compatibilityMutationNeedsDiscovery(record, profile) ||
          // A mounted-but-closed dialog opens by filling or resizing itself.
          (record.target.nodeType === 1 &&
            (/** @type {Element} */ (record.target)).matches('[role="dialog"]')) ||
          (record.target.nodeType === 1 &&
            (/** @type {Element} */ (record.target)).matches(composed.self)) ||
          (!insideContent(record, composed.content) &&
            [...record.addedNodes, ...record.removedNodes].some(relevant)) ||
          // The app dropped a decoration layer from a host it kept (a React
          // mount clearing #root): render again so the decoration is rebuilt.
          [...record.removedNodes].some(
            (node) => node.nodeType === 1 && (/** @type {Element} */ (node)).matches?.("[data-coskin-decoration]:not([data-coskin-disposed])"),
          )),
  );
}

// Generic state attributes; Codex data-* names come from the app profile.
const observedAttributes = [
  "class",
  "hidden",
  "aria-hidden",
  "aria-selected",
  "aria-current",
  "aria-disabled",
  "disabled",
  "href",
  "aria-describedby",
  "role",
];
/**
 * Observer options for discovery: the attribute filter covers the generic
 * state attributes, the paint vocabulary and every attribute the compiled
 * profile and hotfix match on (markers, guards, names, ids, contexts).
 * @param {CompatibilityProfile} [profile]
 */
export function discoveryMutationOptions(profile = defaultCompatibility) {
  const attributes = new Set([
    ...observedAttributes,
    ...paintOf(profile).observedAttributes,
    ...(profile.observedAttributes || []),
  ]);
  for (const selector of [
    ...profile.anchors,
    ...profile.protect,
    ...profile.messageAnchors,
    ...profile.surfaceFixes.map((fix) => fix.selector),
    ...(profile.targetSelectors || []),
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
