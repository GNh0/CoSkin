// @ts-check
import { NativePaintScope } from "./native-paint.js";

/**
 * @param {{ target: string, el: Element }} target
 * @returns {SVGSVGElement | null}
 */
export function nativeIconFor(target) {
  // A chat row's native glyph conveys running/unread/review state, not its theme identity.
  if (target.target === "sidebar.thread-row") return null;
  const icons = [...target.el.querySelectorAll("svg")].filter((svg) =>
    !svg.closest("[data-coskin-decoration],[data-coskin-ui]") &&
    svg.closest('button,[role="button"],[role="menuitem"]') === target.el,
  );
  return icons.length === 1 ? icons[0] : null;
}

/** Reserve a leading theme icon without moving or hiding native trailing state glyphs. */
export class ThreadIconLayout {
  /**
   * @param {Element} element
   * @param {(node: Element) => CSSStyleDeclaration} [computed]
   */
  constructor(element, computed = (node) => getComputedStyle(node)) {
    this.element = element;
    this.computed = computed;
    this.scope = new NativePaintScope();
    /** @type {number | undefined} */
    this.padding;
    /** @type {string | undefined} */
    this.direction;
  }
  /**
   * @param {import("../core/contracts.ts").LayerStyle} style
   * @param {{ height: number }} row
   */
  position(style, row) {
    if (this.padding === undefined) {
      const native = this.computed(this.element);
      this.padding = Math.max(0, parseFloat(native.paddingInlineStart) || 0);
      this.direction = native.direction;
    }
    const size = style.sizePx || 16;
    const padding = style.paddingPx || 0;
    const box = size + 2 * padding;
    // A top-level pinned chat has no native start padding (its own glyph carries
    // the inset), which put the icon on the row edge, out of line with chats in
    // folders. The icon keeps at least its vertical margin from the edge.
    const inset = Math.max(this.padding, (row.height - box) / 2);
    this.scope.set(this.element, "padding-inline-start", `${inset + box + 6}px`);
    return {
      inset: "auto",
      left: this.direction === "rtl" ? "auto" : `${inset}px`,
      right: this.direction === "rtl" ? `${inset}px` : "auto",
      top: `${(row.height - box) / 2}px`,
      width: `${size}px`, height: `${size}px`, padding: `${padding}px`,
      backgroundOrigin: "content-box", backgroundClip: "content-box",
    };
  }
  dispose() {
    this.scope.dispose();
    this.padding = undefined;
  }
}
