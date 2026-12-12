// @ts-check
/** @typedef {{ value: string, priority: string }} PaintValue */
/** @typedef {{ original: PaintValue, applied: PaintValue, owners: Map<symbol, PaintValue> }} PaintState */
/** Painted nodes are always styleable (HTML/SVG); callers may hold them as plain `Element`. */
/** @param {Element} element */
const styleOf = (element) => /** @type {HTMLElement} */ (element).style;
/** @type {WeakMap<Element, Map<string, PaintState>>} */
const properties = new WeakMap();
/** @type {WeakMap<Document, CSSStyleDeclaration>} */
const parsers = new WeakMap();
/**
 * @param {Element} element
 * @param {string} property
 * @param {PaintValue} desired
 * @returns {PaintValue}
 */
const normalized = (element, property, desired) => {
  const document = element.ownerDocument;
  if (!document?.createElement) return desired;
  let style = parsers.get(document);
  if (!style) {
    style = document.createElement("div").style;
    parsers.set(document, style);
  }
  style.removeProperty(property);
  style.setProperty(property, desired.value, desired.priority);
  return {
    value: style.getPropertyValue(property),
    priority: style.getPropertyPriority(property),
  };
};
/**
 * @param {Element} element
 * @param {string} property
 * @returns {PaintValue}
 */
const read = (element, property) => ({
  value: styleOf(element).getPropertyValue(property),
  priority: styleOf(element).getPropertyPriority(property),
});
/** @param {PaintValue} left @param {PaintValue} right */
const equal = (left, right) =>
  left.value === right.value && left.priority === right.priority;
/** @param {Element} element @param {string} property @param {PaintValue} desired */
const write = (element, property, desired) => {
  if (equal(read(element, property), desired)) return read(element, property);
  if (desired.value)
    styleOf(element).setProperty(property, desired.value, desired.priority);
  else styleOf(element).removeProperty(property);
  return read(element, property);
};

/** Shared ownership prevents overlapping app/main/composer paint from restoring another skin override. */
export class NativePaintScope {
  constructor() {
    this.owner = Symbol("CoSkin native paint");
    /** @type {Map<Element, Set<string>>} */
    this.entries = new Map();
  }
  /**
   * @param {Element} element
   * @param {string} property
   * @param {string} value
   * @param {string} [priority]
   */
  set(element, property, value, priority = "important") {
    let node = properties.get(element);
    if (!node) {
      node = new Map();
      properties.set(element, node);
    }
    let state = node.get(property);
    const actual = read(element, property);
    if (!state) {
      state = { original: actual, applied: actual, owners: new Map() };
      node.set(property, state);
    } else if (!equal(actual, state.applied)) state.original = actual;
    const desired = normalized(element, property, { value, priority });
    state.owners.delete(this.owner);
    state.owners.set(this.owner, desired);
    state.applied = write(element, property, desired);
    let tracked = this.entries.get(element);
    if (!tracked) {
      tracked = new Set();
      this.entries.set(element, tracked);
    }
    tracked.add(property);
  }
  /** @param {Element} element */
  release(element) {
    const tracked = this.entries.get(element);
    if (!tracked) return;
    const node = properties.get(element);
    for (const property of tracked) {
      const state = node?.get(property);
      if (!state) continue;
      const actual = read(element, property);
      if (!equal(actual, state.applied)) state.original = actual;
      state.owners.delete(this.owner);
      const remaining = [...state.owners.values()];
      state.applied = write(
        element,
        property,
        remaining.at(-1) || state.original,
      );
      if (!remaining.length) node?.delete(property);
    }
    if (!node?.size) properties.delete(element);
    this.entries.delete(element);
  }
  dispose() {
    for (const element of this.entries.keys()) this.release(element);
  }
}
