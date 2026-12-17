// @ts-check
// Electron's <webview> methods (getURL, executeJavaScript) belong to the page's
// own JavaScript world. When CoSkin's renderer runs in its isolated world it
// cannot see them, so a small helper installed in the page world paints MCP
// guests for it. The helper holds no host access and accepts no program text:
// a request names the paint action and its two parameters, and the helper
// builds the fixed MCP guest paint program from a template it received when
// the host installed it. Page scripts can already script the original app's
// MCP sandbox guests themselves, so the helper adds no reach beyond that; it
// only must not become a way to run arbitrary code in them.
import { mcpGuestPaintProgram } from "./mcp-guest-paint.js";

/**
 * An Electron <webview>; its methods exist only in the page's JavaScript world.
 * @typedef {Element & {
 *   getURL?: () => string,
 *   executeJavaScript?: (code: string) => Promise<unknown>,
 * }} WebviewElement
 */
/** @typedef {{ protocol: string, host: string }} SandboxPattern */
/** @typedef {{ paintedDocuments: number, opaqueSurfaces: number }} GuestPaintResult */
/**
 * The paint program as literal text with two slots: `OWNER_SLOT` takes the
 * owner as a JSON string, `ACTIVE_SLOT` takes `true` or `false`.
 * @typedef {(string | 0 | 1)[]} GuestProgramTemplate
 */

export const MCP_SANDBOX = Object.freeze({
  protocol: "codex-sandbox:",
  host: "^mcp-app-[a-f0-9]+\\.web-sandbox\\.oaiusercontent\\.com$",
});
const OWNER_SLOT = 0;
const ACTIVE_SLOT = 1;
// Owners, guest ids and request ids are crypto.randomUUID() values.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Message types carry a version: a helper left in the page by an older CoSkin
// (it ran any program it was sent) ignores these and cannot answer them.
const REQUEST = "coskin-guest-request-2";
const RESULT = "coskin-guest-result-2";
// Upper bound for a believable diagnostic count from a guest.
const RESULT_LIMIT = 1_000_000;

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

/**
 * Splits a program builder's output into literal text and the two parameter
 * slots. The builder must embed the owner once as a JSON string and the
 * active flag once as a boolean literal; anything else is refused, so a change
 * to the program's format cannot silently produce a template that runs
 * something other than the builder's own output.
 * @param {(owner: string, active: boolean) => string} build
 * @returns {GuestProgramTemplate}
 */
export function guestProgramTemplate(build) {
  const owner = "00000000-0000-4000-8000-0000c05k1n00";
  const token = JSON.stringify(owner);
  const on = build(owner, true);
  const off = build(owner, false);
  let at = 0;
  while (at < on.length && on[at] === off[at]) at++;
  if (!on.startsWith("true", at) || !off.startsWith("false", at) || on.slice(at + 4) !== off.slice(at + 5))
    throw Error("Guest program has no single active flag");
  /** @type {GuestProgramTemplate} */
  const template = [];
  for (const [text, slot] of /** @type {[string, 0 | 1 | null][]} */ ([[on.slice(0, at), ACTIVE_SLOT], [on.slice(at + 4), null]])) {
    const pieces = text.split(token);
    for (let index = 0; index < pieces.length; index++) {
      if (index) template.push(OWNER_SLOT);
      if (pieces[index]) template.push(pieces[index]);
    }
    if (slot !== null) template.push(slot);
  }
  if (template.filter((part) => part === OWNER_SLOT).length !== 1)
    throw Error("Guest program has no single owner");
  return template;
}

/**
 * @param {GuestProgramTemplate} template
 * @param {string} owner
 * @param {boolean} active
 */
export function fillGuestProgram(template, owner, active) {
  if (!UUID.test(owner) || typeof active !== "boolean") throw TypeError("Invalid guest paint parameters");
  return template.map((part) => (part === OWNER_SLOT ? JSON.stringify(owner) : part === ACTIVE_SLOT ? String(active) : part)).join("");
}

/** @type {GuestProgramTemplate | undefined} */
let paintTemplate;
/** The fixed MCP guest paint program, split once into its template. */
export function mcpGuestTemplate() {
  return (paintTemplate ??= guestProgramTemplate(mcpGuestPaintProgram));
}

/**
 * Only a well-formed paint diagnostic is believed. Replies through the page
 * world cannot be authenticated (see GuestScripting), so they only ever feed
 * diagnostics and are bounded here.
 * @param {unknown} value
 * @returns {GuestPaintResult}
 */
export function guestPaintResult(value) {
  const result = /** @type {Partial<GuestPaintResult> | null} */ (value);
  const count = (/** @type {unknown} */ n) => Number.isSafeInteger(n) && /** @type {number} */ (n) >= 0 && /** @type {number} */ (n) <= RESULT_LIMIT;
  if (!result || typeof result !== "object" || !count(result.paintedDocuments) || !count(result.opaqueSurfaces))
    throw Object.assign(Error("Guest paint returned an unexpected result"), { name: "InvalidResult" });
  return { paintedDocuments: /** @type {number} */ (result.paintedDocuments), opaqueSurfaces: /** @type {number} */ (result.opaqueSurfaces) };
}

// Runs in the page world, so it is kept as source text: a bundled function's
// toString() would carry the bundler's helpers (e.g. keepNames wrappers), which
// do not exist in the page world. The listener is registered before the marker,
// so a marked page always has a working helper. Requests are data only: an
// action name, a guest id and the owner/active parameters, each validated; the
// program is assembled here from the template baked into this helper's source.
const GUEST_BRIDGE_SHIM = `(sandbox, template, types) => {
  if (window.__coskinGuestBridge2) return true;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const host = new RegExp(sandbox.host);
  const allowed = (view) => {
    try {
      const url = new URL(view.getURL());
      return url.protocol === sandbox.protocol && host.test(url.hostname) &&
        !url.port && !url.username && !url.password;
    } catch {
      return false;
    }
  };
  const program = (owner, active) => {
    let text = "";
    for (const part of template) text += part === 0 ? '"' + owner + '"' : part === 1 ? (active ? "true" : "false") : part;
    return text;
  };
  window.addEventListener("message", (event) => {
    const data = event.data;
    if (event.source !== window || !data || data.type !== types.request || typeof data.id !== "string" || !uuid.test(data.id)) return;
    const reply = (fields) => window.postMessage(Object.assign({ type: types.result, id: data.id }, fields), "*");
    if (data.action !== "paint" || typeof data.guest !== "string" || !uuid.test(data.guest) ||
      typeof data.owner !== "string" || !uuid.test(data.owner) || typeof data.active !== "boolean")
      return reply({ ok: false, error: "BadRequest" });
    const view = Array.from(document.querySelectorAll("webview[data-coskin-guest]"))
      .find((element) => element.getAttribute("data-coskin-guest") === data.guest);
    if (!view || typeof view.executeJavaScript !== "function") return reply({ ok: false, error: "Unavailable" });
    if (!allowed(view)) return reply({ ok: false, error: "NotAllowed" });
    const code = program(data.owner, data.active);
    Promise.resolve()
      .then(() => view.executeJavaScript(code))
      .then((result) => reply({ ok: true, result }), (error) => reply({ ok: false, error: (error && error.name) || "Error" }));
  });
  Object.defineProperty(window, "__coskinGuestBridge2", { value: true });
  if (!("__coskinGuestBridge" in window)) Object.defineProperty(window, "__coskinGuestBridge", { value: true });
  return true;
}`;

/**
 * The page helper with its paint template. The host installs this string in
 * the page world, so the template comes from CoSkin, never from a message.
 * @param {GuestProgramTemplate} [template]
 */
export function guestBridgeSource(template = mcpGuestTemplate()) {
  return (
    "(" + GUEST_BRIDGE_SHIM + ")(" +
    [MCP_SANDBOX, template, { request: REQUEST, result: RESULT }].map((value) => JSON.stringify(value)).join(",") +
    ")"
  );
}

/**
 * Paints guests directly when the webview API is visible, else through the page
 * helper. A page script sees the helper's messages and can answer them first;
 * no secret survives that (replies are broadcast to page listeners, and the
 * helper itself runs on builtins the page may have replaced), so replies are
 * bounded diagnostics only and nothing CoSkin decides depends on them.
 */
export class GuestScripting {
  /**
   * @param {Window | null | undefined} window
   * @param {number} [timeoutMs]
   * @param {GuestProgramTemplate} [template]
   */
  constructor(window, timeoutMs = 10_000, template = undefined) {
    this.window = window;
    this.timeoutMs = timeoutMs;
    this.template = template;
    /** @type {Map<string, { view: WebviewElement, resolve: (value: unknown) => void, reject: (error: Error) => void, timer: ReturnType<typeof setTimeout> }>} */
    this.pending = new Map();
    /** @param {MessageEvent} event */
    this.listener = (event) => {
      const data = event.data;
      if (event.source !== this.window || !data || data.type !== RESULT || typeof data.id !== "string") return;
      const entry = this.pending.get(data.id);
      if (!entry) return;
      this.settle(data.id, entry);
      if (data.ok) entry.resolve(data.result);
      else entry.reject(Object.assign(Error(String(data.error).slice(0, 40)), { name: String(data.error).slice(0, 40) }));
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
   * Runs the fixed MCP guest paint program for `owner` in the guest.
   * @param {WebviewElement} view
   * @param {string} owner
   * @param {boolean} active
   * @returns {Promise<GuestPaintResult>}
   */
  async paint(view, owner, active) {
    const program = fillGuestProgram(this.template ?? mcpGuestTemplate(), owner, active);
    if (this.direct(view)) {
      if (!this.sandboxView(view)) throw Object.assign(Error("Guest is not the MCP sandbox"), { name: "NotAllowed" });
      return guestPaintResult(await /** @type {(code: string) => Promise<unknown>} */ (view.executeJavaScript)(program));
    }
    return guestPaintResult(await this.request(view, { action: "paint", owner, active }));
  }
  /**
   * @param {WebviewElement} view
   * @param {{ action: "paint", owner: string, active: boolean }} fields
   * @returns {Promise<unknown>}
   */
  request(view, fields) {
    const guest = view.getAttribute("data-coskin-guest");
    if (!guest || !UUID.test(guest)) view.setAttribute("data-coskin-guest", crypto.randomUUID());
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(Object.assign(Error("Guest helper did not answer"), { name: "TimeoutError" }));
      }, this.timeoutMs);
      this.pending.set(id, { view, resolve, reject, timer });
      /** @type {Window} */ (this.window).postMessage(
        { type: REQUEST, id, guest: view.getAttribute("data-coskin-guest"), ...fields },
        "*",
      );
    });
  }
  /**
   * Abandons requests still waiting for `view`, e.g. after its guest navigated:
   * a late reply describes the old document and is ignored.
   * @param {WebviewElement} view
   */
  cancel(view) {
    for (const [id, entry] of this.pending)
      if (entry.view === view) {
        this.settle(id, entry);
        entry.reject(Object.assign(Error("Guest document changed"), { name: "StaleGuest" }));
      }
  }
  /**
   * @param {string} id
   * @param {{ timer: ReturnType<typeof setTimeout> }} entry
   */
  settle(id, entry) {
    this.pending.delete(id);
    clearTimeout(entry.timer);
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
