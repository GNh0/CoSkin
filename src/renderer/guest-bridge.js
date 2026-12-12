// @ts-check
// Electron's <webview> methods (getURL, executeJavaScript) belong to the page's
// own JavaScript world. When CoSkin's renderer runs in its isolated world it
// cannot see them, so a small helper installed in the page world runs the fixed
// MCP guest paint program for it. The helper holds no host access: it can only
// script MCP sandbox guests, which page scripts can already do themselves.

/**
 * An Electron <webview>; its methods exist only in the page's JavaScript world.
 * @typedef {Element & {
 *   getURL?: () => string,
 *   executeJavaScript?: (code: string) => Promise<unknown>,
 * }} WebviewElement
 */
/** @typedef {{ protocol: string, host: string }} SandboxPattern */

export const MCP_SANDBOX = Object.freeze({
  protocol: "codex-sandbox:",
  host: "^mcp-app-[a-f0-9]+\\.web-sandbox\\.oaiusercontent\\.com$",
});

/**
 * True for the original app's MCP sandbox guest URL (no port or credentials).
 * @param {string} value
 */
export function mcpSandboxURL(value) {
  try {
    const url = new URL(value);
    return (
      url.protocol === MCP_SANDBOX.protocol &&
      new RegExp(MCP_SANDBOX.host).test(url.hostname) &&
      !url.port &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

// Runs in the page world, so it is kept as source text: a bundled function's
// toString() would carry the bundler's helpers (e.g. keepNames wrappers), which
// do not exist in the page world. The listener is registered before the marker,
// so a marked page always has a working helper.
const GUEST_BRIDGE_SHIM = `(sandbox) => {
  if (window.__coskinGuestBridge) return true;
  const allowed = (view) => {
    try {
      const url = new URL(view.getURL());
      return url.protocol === sandbox.protocol && new RegExp(sandbox.host).test(url.hostname) &&
        !url.port && !url.username && !url.password;
    } catch {
      return false;
    }
  };
  window.addEventListener("message", (event) => {
    const data = event.data;
    if (event.source !== window || !data || data.type !== "coskin-guest-request") return;
    const reply = (fields) => window.postMessage(Object.assign({ type: "coskin-guest-result", id: data.id }, fields), "*");
    const view = Array.from(document.querySelectorAll("webview[data-coskin-guest]"))
      .find((element) => element.getAttribute("data-coskin-guest") === String(data.guest));
    if (!view || typeof view.executeJavaScript !== "function" || typeof data.program !== "string")
      return reply({ ok: false, error: "Unavailable" });
    if (data.check === "url") return reply({ ok: true, result: allowed(view) });
    if (!allowed(view)) return reply({ ok: false, error: "NotAllowed" });
    Promise.resolve()
      .then(() => view.executeJavaScript(data.program))
      .then((result) => reply({ ok: true, result }), (error) => reply({ ok: false, error: (error && error.name) || "Error" }));
  });
  Object.defineProperty(window, "__coskinGuestBridge", { value: true });
  return true;
}`;

export function guestBridgeSource() {
  return "(" + GUEST_BRIDGE_SHIM + ")(" + JSON.stringify(MCP_SANDBOX) + ")";
}

/** Runs guest programs directly when the webview API is visible, else through the page helper. */
export class GuestScripting {
  /**
   * @param {Window | null | undefined} window
   * @param {number} [timeoutMs]
   */
  constructor(window, timeoutMs = 10_000) {
    this.window = window;
    this.timeoutMs = timeoutMs;
    /** @type {Map<string, { resolve: (value: unknown) => void, reject: (error: Error) => void, timer: ReturnType<typeof setTimeout> }>} */
    this.pending = new Map();
    /** @param {MessageEvent} event */
    this.listener = (event) => {
      const data = event.data;
      if (event.source !== this.window || !data || data.type !== "coskin-guest-result") return;
      const entry = this.pending.get(data.id);
      if (!entry) return;
      this.pending.delete(data.id);
      clearTimeout(entry.timer);
      if (data.ok) entry.resolve(data.result);
      else entry.reject(Object.assign(Error(String(data.error)), { name: String(data.error) }));
    };
    window?.addEventListener?.("message", this.listener);
  }
  /** @param {WebviewElement} view */
  direct(view) {
    return typeof view.executeJavaScript === "function";
  }
  /** Synchronous URL check where the page API is visible; otherwise the src attribute. */
  /** @param {WebviewElement} view */
  sandboxView(view) {
    try {
      if (typeof view.getURL === "function") return mcpSandboxURL(view.getURL());
      return mcpSandboxURL(view.getAttribute("src") || "");
    } catch {
      // Electron's guest is not ready immediately after the portal is mounted.
      return false;
    }
  }
  /**
   * @param {WebviewElement} view
   * @param {string} program
   * @returns {Promise<unknown>}
   */
  run(view, program) {
    if (this.direct(view)) return /** @type {(code: string) => Promise<unknown>} */ (view.executeJavaScript)(program);
    return this.request(view, { program });
  }
  /**
   * @param {WebviewElement} view
   * @param {{ program?: string, check?: string }} fields
   * @returns {Promise<unknown>}
   */
  request(view, fields) {
    if (!view.hasAttribute("data-coskin-guest"))
      view.setAttribute("data-coskin-guest", crypto.randomUUID());
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(Object.assign(Error("Guest helper did not answer"), { name: "TimeoutError" }));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      /** @type {Window} */ (this.window).postMessage(
        { type: "coskin-guest-request", id, guest: view.getAttribute("data-coskin-guest"), program: "", ...fields },
        "*",
      );
    });
  }
  dispose() {
    this.window?.removeEventListener?.("message", this.listener);
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(Object.assign(Error("Disposed"), { name: "AbortError" }));
    }
    this.pending.clear();
  }
}
