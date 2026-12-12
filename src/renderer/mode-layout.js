// @ts-check
import { defaultPaint } from "./profile-selectors.js";

/** Reserve real layout space for temporary mode controls, then restore exact inline styles. */
export function createModeLayout(doc = document, readStyle = getComputedStyle) {
  /** @type {HTMLElement | null | undefined} */
  let surface;
  /** @type {string[][]} */
  let saved = [];
  return {
    /** @param {boolean} active */
    update(active) {
      const next = active
        ? /** @type {HTMLElement | null} */ (doc.querySelector(defaultPaint.workspaceMarker))
        : null;
      if (surface === next) return;
      if (surface) {
        for (const [property, value, priority] of saved) {
          if (value) surface.style.setProperty(property, value, priority);
          else surface.style.removeProperty(property);
        }
      }
      surface = next;
      if (!surface) return;
      const target = surface;
      saved = ["padding-top", "box-sizing"].map((property) => [
        property,
        target.style.getPropertyValue(property),
        target.style.getPropertyPriority(property),
      ]);
      const top = parseFloat(readStyle(surface).paddingTop) || 0;
      surface.style.setProperty("box-sizing", "border-box", "important");
      surface.style.setProperty("padding-top", `${top + 64}px`, "important");
    },
    dispose() {
      this.update(false);
    },
  };
}
