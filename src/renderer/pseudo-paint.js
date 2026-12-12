// @ts-check
import { NativePaintScope } from "./native-paint.js";

/** @type {WeakMap<Document, { style: HTMLStyleElement, owners: number }>} */
const sheets = new WeakMap();
// Only discovery plans can opt an element in. Rules cannot provide CSS or scripts.
const css = ["before", "after"]
  .map(
    (part) =>
      '[style*="--coskin-native-' +
      part +
      '-background:"]::' +
      part +
      "{background:var(--coskin-native-" +
      part +
      "-background)!important}",
  )
  .join("\n");
export class NativePseudoPaint {
  /** @param {Document} document */
  constructor(document) {
    this.document = document;
    this.scope = new NativePaintScope();
    /** @type {Map<Element, string>} */
    this.parts = new Map();
  }
  /** @param {{ element: Element, pseudoBackdrops?: string[] }[]} sources */
  sync(sources) {
    if (this.disposed) return;
    const next = new Map(
      sources
        .filter((source) => source.pseudoBackdrops?.length)
        .map((source) => [
          source.element,
          /** @type {string[]} */ (source.pseudoBackdrops).join(","),
        ]),
    );
    for (const [element, parts] of this.parts)
      if (next.get(element) !== parts) {
        this.scope.release(element);
        this.parts.delete(element);
      }
    for (const [element, parts] of next) {
      for (const part of parts.split(","))
        this.scope.set(
          element,
          "--coskin-native-" + part + "-background",
          "transparent",
        );
      this.parts.set(element, parts);
    }
    if (this.parts.size && !this.sheet) {
      let sheet = sheets.get(this.document);
      if (!sheet) {
        const style = this.document.createElement("style");
        style.dataset.coskinUi = "";
        style.textContent = css;
        (this.document.head || this.document.documentElement).append(style);
        sheet = { style, owners: 0 };
        sheets.set(this.document, sheet);
      }
      sheet.owners++;
      this.sheet = sheet;
    }
    if (!this.parts.size) this.releaseSheet();
  }
  releaseSheet() {
    if (!this.sheet) return;
    if (--this.sheet.owners === 0) {
      this.sheet.style.remove();
      sheets.delete(this.document);
    }
    this.sheet = null;
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.scope.dispose();
    this.parts.clear();
    this.releaseSheet();
  }
}
