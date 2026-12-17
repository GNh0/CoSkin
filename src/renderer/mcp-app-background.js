// @ts-check
import { NativePaintScope } from "./native-paint.js";
import { defaultPaint } from "./profile-selectors.js";
import { GuestScripting } from "./guest-bridge.js";

// The full-page MCP app host comes from the app profile. Which guest URLs count
// as the original app's sandbox stays code-owned (it gates guest scripting).
const hostSelector = defaultPaint.mcpHost;
const protectedSelector =
  '[hidden],[aria-hidden="true"],[data-coskin-ui],[data-coskin-decoration],[data-coskin-transition],[role="dialog"],[role="menu"],[role="tooltip"]';

/** @typedef {import("./guest-bridge.js").WebviewElement} WebviewElement */
/**
 * @typedef {object} GuestState
 * @property {boolean | null} active
 * @property {number} version
 * @property {Promise<void>} pending
 * @property {import("./guest-bridge.js").GuestPaintResult | null} result
 * @property {string | null} error
 */
/** @typedef {(event?: Event | MutationRecord[]) => void} WatchUpdate */

/**
 * @param {Document} document
 * @param {Element} host
 * @param {WebviewElement} view
 * @param {GuestScripting} scripting
 */
function pageView(document, host, view, scripting) {
  if (
    !host.isConnected ||
    !view.isConnected ||
    view.closest(hostSelector) !== host ||
    host.closest(protectedSelector) ||
    view.closest(protectedSelector) ||
    /** @type {Window} */ (document.defaultView).getComputedStyle(host).position !== "fixed" ||
    !scripting.sandboxView(view)
  )
    return false;
  const bounds = host.getBoundingClientRect();
  const rect = view.getBoundingClientRect();
  return (
    bounds.width >= 180 &&
    bounds.height >= 180 &&
    rect.width >= bounds.width * 0.9 &&
    rect.height >= bounds.height * 0.9 &&
    Math.abs(rect.left - bounds.left) <= 2 &&
    Math.abs(rect.top - bounds.top) <= 2
  );
}

// Full-page MCP apps are body portals outside #root. Their native hosts and
// verified original app page shells inherit the skin. External browser pages
// and app content cards keep their own paint. Guest code is fixed by CoSkin:
// only the owner and the on/off flag reach the guest program.
export class McpAppBackground {
  /** @param {Document} document */
  constructor(document) {
    this.document = document;
    /** @type {Map<WebviewElement, { host: Element, observer: MutationObserver, update: WatchUpdate }>} */
    this.watching = new Map();
    /** @type {Map<WebviewElement, NativePaintScope>} */
    this.paint = new Map();
    this.enabled = false;
    this.disposed = false;
    this.guestOwner = crypto.randomUUID();
    /** @type {Map<WebviewElement, GuestState>} */
    this.guests = new Map();
    // Guest scripting goes through the page helper when CoSkin runs isolated.
    this.scripting = new GuestScripting(document.defaultView);
  }
  /** @param {unknown} enabled */
  refresh(enabled) {
    if (this.disposed) return;
    this.enabled = !!enabled;
    /** @type {Map<WebviewElement, Element>} */
    const live = new Map();
    if (this.enabled)
      for (const host of [
        ...this.document.querySelectorAll(hostSelector),
      ].slice(0, 32))
        for (const view of /** @type {NodeListOf<WebviewElement>} */ (host.querySelectorAll("webview")))
          if (view.closest(hostSelector) === host) live.set(view, host);
    for (const [view, watch] of this.watching)
      if (live.get(view) !== watch.host) {
        watch.observer.disconnect();
        for (const event of ["dom-ready", "did-navigate"])
          view.removeEventListener(event, watch.update);
        this.watching.delete(view);
        this.release(view);
      }
    for (const [view, host] of live) {
      if (!this.watching.has(view)) {
        /** @type {WatchUpdate} */
        const update = (event) =>
          this.update(
            view,
            host,
            /** @type {Event | undefined} */ (event)?.type === "dom-ready" || /** @type {Event | undefined} */ (event)?.type === "did-navigate",
          );
        const observer = new (/** @type {Window & typeof globalThis} */ (this.document.defaultView).MutationObserver)(update);
        for (const element of [host, view])
          observer.observe(element, {
            attributes: true,
            attributeFilter: ["style", "class", "hidden", "aria-hidden"],
          });
        for (const event of ["dom-ready", "did-navigate"])
          view.addEventListener(event, update);
        this.watching.set(view, { host, observer, update });
      }
      this.update(view, host);
    }
  }
  /**
   * @param {WebviewElement} view
   * @param {Element} host
   */
  update(view, host, navigated = false) {
    if (
      this.disposed ||
      !this.enabled ||
      !pageView(this.document, host, view, this.scripting)
    ) {
      this.release(view);
      return;
    }
    let scope = this.paint.get(view);
    if (!scope) {
      scope = new NativePaintScope();
      this.paint.set(view, scope);
    }
    // Scoped observation catches native inline rewrites; unchanged writes are
    // no-ops, so our own mutations cannot create a repaint loop.
    scope.set(host, "background-color", "transparent");
    scope.set(view, "background-color", "transparent");
    // A request still waiting on the previous guest document is dropped.
    if (navigated) this.scripting.cancel(view);
    this.syncGuest(view, true, navigated);
  }
  /**
   * @param {WebviewElement} view
   * @param {boolean} active
   * @returns {Promise<void>}
   */
  syncGuest(view, active, force = false) {
    let state = this.guests.get(view);
    if (!state) {
      if (!active) return Promise.resolve();
      state = {
        active: null,
        version: 0,
        pending: Promise.resolve(),
        result: null,
        error: null,
      };
      this.guests.set(view, state);
    }
    if (state.active === active && !force) return state.pending;
    state.active = active;
    const version = ++state.version;
    state.pending = state.pending
      .then(async () => {
        if (version !== state.version) return;
        try {
          state.result = await this.scripting.paint(view, this.guestOwner, active);
          state.error = null;
        } catch (error) {
          state.error = /** @type {{ name?: string } | null | undefined} */ (error)?.name || "Error";
        }
      })
      .then(() => {
        if (
          !state.active &&
          !this.watching.has(view) &&
          version === state.version
        )
          this.guests.delete(view);
      });
    return state.pending;
  }
  heartbeat() {
    if (this.disposed) return;
    return Promise.all(
      [...this.paint.keys()].map((view) => this.syncGuest(view, true, true)),
    );
  }
  /** @param {WebviewElement} view */
  release(view) {
    this.paint.get(view)?.dispose();
    this.paint.delete(view);
    this.syncGuest(view, false);
  }
  diagnostics() {
    let opaqueHostSurfaces = 0;
    for (const view of this.paint.keys())
      for (const element of [/** @type {{ host: Element }} */ (this.watching.get(view)).host, view]) {
        const color =
          /** @type {Window} */ (this.document.defaultView).getComputedStyle(element).backgroundColor;
        if (
          color !== "transparent" &&
          !/^rgba\([^)]*,\s*0(?:\.0+)?\)$/.test(color)
        )
          opaqueHostSurfaces++;
      }
    const guests = [...this.guests].filter(([view]) => this.paint.has(view));
    return {
      paintedWebviews: this.paint.size,
      opaqueHostSurfaces,
      paintedGuestDocuments: guests.reduce(
        (n, [, state]) => n + (state.result?.paintedDocuments || 0),
        0,
      ),
      opaqueGuestSurfaces: guests.reduce(
        (n, [, state]) => n + (state.result?.opaqueSurfaces || 0),
        0,
      ),
      failedGuests: guests.filter(([, state]) => state.error).length,
    };
  }
  dispose() {
    this.refresh(false);
    this.disposed = true;
    return Promise.all([...this.guests.values()].map((state) => state.pending)).finally(() =>
      this.scripting.dispose(),
    );
  }
}
