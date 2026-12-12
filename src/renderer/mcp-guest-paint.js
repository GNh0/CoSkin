// @ts-check
import { defaultPaint } from "./profile-selectors.js";

// Code-owned reading paint; themes cannot supply guest selectors or scripts.
export const MCP_APP_READING_PAINT = Object.freeze({
  rgb: [12, 18, 28],
  opacity: 0.6,
  primary: "#ffffff",
  secondary: "#f8fbff",
  tertiary: "#f2f6fc",
});

// The original app's page-shell markers inside the guest, from the app
// profile. They are passed as data; the guest program itself is fixed.
export const MCP_GUEST_MARKERS = Object.freeze({
  shell: defaultPaint.mcpGuestShell,
  clear: defaultPaint.mcpGuestClear,
  protect: defaultPaint.mcpGuestProtect,
  frame: defaultPaint.mcpGuestFrame,
});

/** @typedef {{ value: string, priority: string }} StyleValue */
/**
 * @typedef {object} GuestDocumentEntry
 * @property {MutationObserver} observer
 * @property {Map<HTMLElement, Map<string, { original: StyleValue, applied: StyleValue }>>} paint
 * @property {Set<HTMLElement>} clear
 * @property {boolean} qualified
 */
/**
 * @typedef {object} GuestPaintOptions
 * @property {string} owner
 * @property {boolean} active
 * @property {typeof MCP_APP_READING_PAINT} reading
 * @property {typeof MCP_GUEST_MARKERS} markers
 */

// Serialized into a verified native MCP guest. Keep the function self-contained.
/**
 * @param {GuestPaintOptions} options
 * @returns {{ paintedDocuments: number, opaqueSurfaces: number }}
 */
function paintNativeMcpGuest({ owner, active, reading, markers }) {
  if (
    window.location.protocol !== "codex-sandbox:" ||
    !/^mcp-app-[a-f0-9]+\.web-sandbox\.oaiusercontent\.com$/.test(
      window.location.hostname,
    )
  )
    return { paintedDocuments: 0, opaqueSurfaces: 0 };
  const key = "__coskinMcpGuestPaint";
  const previous = window[key];
  if (!active) {
    if (previous?.owner === owner) previous.dispose();
    return { paintedDocuments: 0, opaqueSurfaces: 0 };
  }
  if (previous?.owner === owner) {
    previous.lastSeen = Date.now();
    previous.refresh();
    return previous.diagnostics();
  }
  previous?.dispose();
  /** @type {Map<Document, GuestDocumentEntry>} */
  const documents = new Map(),
    /** @type {Map<HTMLIFrameElement, () => void>} */
    frames = new Map(),
    /** @type {WeakMap<Document, CSSStyleDeclaration>} */
    parsers = new WeakMap();
  const protectedSelector =
    '[hidden],[aria-hidden="true"],[role="dialog"],[role="menu"],[role="tooltip"],article,pre,canvas,video,input,textarea,[contenteditable="true"],.monaco-editor,.cm-editor,' +
    markers.protect;
  /** @type {number | null} */
  let pending = null,
    disposed = false;
  /** @type {(el: HTMLElement, name: string) => StyleValue} */
  const read = (el, name) => ({
    value: el.style.getPropertyValue(name),
    priority: el.style.getPropertyPriority(name),
  });
  /** @type {(a: StyleValue, b: StyleValue) => boolean} */
  const equal = (a, b) => a.value === b.value && a.priority === b.priority;
  /** @type {(el: HTMLElement, name: string, value: StyleValue) => void} */
  const write = (el, name, value) => {
    if (value.value) el.style.setProperty(name, value.value, value.priority);
    else el.style.removeProperty(name);
  };
  /** @type {(entry: GuestDocumentEntry, el: HTMLElement) => void} */
  const release = (entry, el) => {
    const properties = entry.paint.get(el);
    if (!properties) return;
    for (const [name, property] of properties) {
      const actual = read(el, name);
      if (equal(actual, property.applied)) write(el, name, property.original);
    }
    entry.paint.delete(el);
  };
  /** @type {(entry: GuestDocumentEntry, el: HTMLElement, name: string, value: string) => void} */
  const set = (entry, el, name, value) => {
    let properties = entry.paint.get(el);
    if (!properties) entry.paint.set(el, (properties = new Map()));
    let property = properties.get(name);
    const actual = read(el, name);
    if (!property) {
      property = { original: actual, applied: actual };
      properties.set(name, property);
    } else if (!equal(actual, property.applied)) property.original = actual;
    let parser = parsers.get(el.ownerDocument);
    if (!parser) {
      parser = el.ownerDocument.createElement("div").style;
      parsers.set(el.ownerDocument, parser);
    }
    parser.removeProperty(name);
    parser.setProperty(name, value, "important");
    const desired = {
      value: parser.getPropertyValue(name),
      priority: parser.getPropertyPriority(name),
    };
    if (!equal(actual, desired)) {
      write(el, name, desired);
      property.applied = read(el, name);
    }
  };
  /** @type {(el: Element, width: number, height: number) => boolean} */
  const fullArea = (el, width, height) => {
    const rect = el.getBoundingClientRect();
    return (
      rect.width >= width * 0.85 &&
      rect.height >= height * 0.8 &&
      rect.left >= -2 &&
      rect.top >= -2 &&
      rect.right <= width + 2 &&
      rect.bottom <= height + 2
    );
  };
  const schedule = () => {
    if (pending !== null || disposed) return;
    pending = window.requestAnimationFrame(() => {
      pending = null;
      if (!disposed) refresh();
    });
  };
  /** @param {Document} doc */
  const syncDocument = (doc) => {
    let entry = documents.get(doc);
    if (!entry) {
      const observer = new (/** @type {Window & typeof globalThis} */ (doc.defaultView).MutationObserver)((records) => {
        const root = doc.getElementById("root");
        const width = doc.documentElement.clientWidth;
        const height = doc.documentElement.clientHeight;
        if (
          records.some(
            ({ target }) =>
              target.nodeType === 1 &&
              !(/** @type {Element} */ (target)).closest(protectedSelector) &&
              (target === doc.documentElement ||
                target === doc.body ||
                target === root ||
                fullArea(/** @type {Element} */ (target), width, height)),
          )
        )
          schedule();
      });
      observer.observe(doc.documentElement, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["class", "style", "hidden", "aria-hidden"],
      });
      entry = {
        observer,
        paint: new Map(),
        clear: new Set(),
        qualified: false,
      };
      documents.set(doc, entry);
    }
    const root = doc.getElementById("root");
    const width = doc.documentElement.clientWidth;
    const height = doc.documentElement.clientHeight;
    // These are the original app's page shell markers, not generic app cards.
    const native =
      root?.tagName === "DIV" &&
      !!root.querySelector(markers.shell);
    entry.qualified = !!(native && width >= 180 && height >= 180);
    /** @type {Set<HTMLElement>} */
    const clear = new Set();
    if (entry.qualified) {
      for (const el of [doc.body, root]) if (el) clear.add(el);
      for (const el of /** @type {NodeListOf<HTMLElement>} */ (/** @type {HTMLElement} */ (root).querySelectorAll(markers.clear))) {
        if (!el.closest(protectedSelector) && fullArea(el, width, height))
          clear.add(el);
      }
      set(
        entry,
        doc.documentElement,
        "background-color",
        "rgba(" + reading.rgb.join(", ") + ", " + reading.opacity + ")",
      );
      set(entry, doc.documentElement, "--color-text", reading.primary);
      set(entry, doc.documentElement, "--color-text-prose", reading.primary);
      set(
        entry,
        doc.documentElement,
        "--color-text-secondary",
        reading.secondary,
      );
      set(
        entry,
        doc.documentElement,
        "--color-text-tertiary",
        reading.tertiary,
      );
      set(entry, doc.body, "color", reading.primary);
      for (const el of clear) set(entry, el, "background-color", "transparent");
    }
    for (const el of entry.paint.keys())
      if (!clear.has(el) && (el !== doc.documentElement || !entry.qualified))
        release(entry, el);
    entry.clear = clear;
  };
  const refresh = () => {
    const live = new Set([document]);
    for (const frame of /** @type {HTMLIFrameElement[]} */ ([...document.querySelectorAll(markers.frame)]).slice(
      0,
      2,
    )) {
      if (!frames.has(frame)) {
        frame.addEventListener("load", schedule);
        frames.set(frame, schedule);
      }
      try {
        if (frame.contentDocument) live.add(frame.contentDocument);
      } catch {
        /* cross-origin app */
      }
    }
    for (const [frame, listener] of frames)
      if (!frame.isConnected) {
        frame.removeEventListener("load", listener);
        frames.delete(frame);
      }
    for (const [doc, entry] of documents)
      if (!live.has(doc)) {
        entry.observer.disconnect();
        for (const el of entry.paint.keys()) release(entry, el);
        documents.delete(doc);
      }
    for (const doc of live) syncDocument(doc);
  };
  const state = {
    owner,
    lastSeen: Date.now(),
    refresh,
    diagnostics() {
      let paintedDocuments = 0,
        opaqueSurfaces = 0;
      for (const [doc, entry] of documents) {
        if (entry.qualified) paintedDocuments++;
        for (const el of entry.clear) {
          const color = /** @type {Window} */ (doc.defaultView).getComputedStyle(el).backgroundColor;
          if (
            color !== "transparent" &&
            !/^rgba\([^)]*,\s*0(?:\.0+)?\)$/.test(color)
          )
            opaqueSurfaces++;
        }
      }
      return { paintedDocuments, opaqueSurfaces };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (pending !== null) window.cancelAnimationFrame(pending);
      clearInterval(lease);
      for (const [frame, listener] of frames)
        frame.removeEventListener("load", listener);
      for (const entry of documents.values()) {
        entry.observer.disconnect();
        for (const el of entry.paint.keys()) release(entry, el);
      }
      documents.clear();
      frames.clear();
      if (window[key] === state) delete window[key];
    },
  };
  // A lost host cannot leave paint behind in a still-mounted guest.
  const lease = setInterval(() => {
    if (Date.now() - state.lastSeen > 60_000) state.dispose();
  }, 5000);
  window[key] = state;
  refresh();
  return state.diagnostics();
}

/**
 * @param {string} owner
 * @param {boolean} active
 */
export function mcpGuestPaintProgram(owner, active) {
  return (
    "(" +
    paintNativeMcpGuest.toString() +
    ")(" +
    JSON.stringify({
      owner,
      active,
      reading: MCP_APP_READING_PAINT,
      markers: MCP_GUEST_MARKERS,
    }) +
    ")"
  );
}
