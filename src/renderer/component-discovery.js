import { defaultCompatibility } from "./app-compatibility.js";
import { PaintSnapshot } from "./surface-discovery.js";

const nativeMessages = ".messaging-root.messaging-embedded .message-bubble";
const protectedComponents =
  '[data-coskin-ui],[data-coskin-decoration],iframe,webview,[role="dialog"],[role="menu"],[role="tooltip"],[popover],pre,[contenteditable="true"],.monaco-editor,.cm-editor,[data-codex-composer-root]';

// Component paint is separate from shell transparency. Existing theme roles
// determine its appearance; discovery never removes native message backgrounds.
export function discoverMessageSurfaces(
  document,
  profile = defaultCompatibility,
  snapshot = new PaintSnapshot(),
) {
  const selector = [nativeMessages, ...profile.messageAnchors].join(",");
  const height = document.defaultView?.innerHeight || 1080;
  const protectedSelector = [protectedComponents, ...profile.protect].join(",");
  const result = [];
  for (const element of snapshot.query(document, selector)) {
    if (
      element.closest(protectedSelector) ||
      element.closest('[hidden],[aria-hidden="true"],[inert]') ||
      !element.closest('main,[role="main"],[data-app-shell-main-surface]')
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
