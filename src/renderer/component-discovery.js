// @ts-check
import { defaultCompatibility } from "./app-compatibility.js";
import { PaintSnapshot } from "./surface-discovery.js";
import { paintOf } from "./profile-selectors.js";

// Native message bubbles, the composer to protect and the main scope come
// from the app profile; the generic protection list is code-owned.
const protectedComponents =
  '[data-coskin-ui],[data-coskin-decoration],iframe,webview,[role="dialog"],[role="menu"],[role="tooltip"],[popover],pre,[contenteditable="true"],.monaco-editor,.cm-editor';

// Component paint is separate from shell transparency. Existing theme roles
// determine its appearance; discovery never removes native message backgrounds.
/**
 * @param {Document} document
 * @param {import("./app-compatibility.js").CompatibilityProfile} [profile]
 * @param {PaintSnapshot} [snapshot]
 * @returns {Element[]}
 */
export function discoverMessageSurfaces(
  document,
  profile = defaultCompatibility,
  snapshot = new PaintSnapshot(),
) {
  const paint = paintOf(profile);
  const selector = [paint.messageBubble, ...profile.messageAnchors].join(",");
  const height = document.defaultView?.innerHeight || 1080;
  const protectedSelector = [
    protectedComponents,
    paint.messageProtect,
    ...profile.protect,
  ].join(",");
  const result = [];
  for (const element of snapshot.query(document, selector)) {
    if (
      element.closest(protectedSelector) ||
      element.closest('[hidden],[aria-hidden="true"],[inert]') ||
      !element.closest(paint.messageScope)
    )
      continue;
    const bounds = snapshot.rect(element);
    // Native messaging may retain a long history. Paint only the viewport and
    // one screen of overscan; the scroll-settled pass refreshes this set.
    if (
      bounds.width <= 0 ||
      bounds.height <= 0 ||
      bounds.bottom < -height ||
      bounds.top > height * 2
    )
      continue;
    const style = snapshot.style(element);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      (style.opacity && Number(style.opacity) === 0)
    )
      continue;
    result.push(element);
  }
  return result;
}
