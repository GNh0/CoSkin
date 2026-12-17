// @ts-check
// Compact, privacy-preserving structural fingerprint of the page for
// `coskin probe`: tags, roles, ARIA state, data-* markers, class tokens,
// geometry and the few computed styles discovery reads. Text is never copied:
// it becomes a same-length placeholder (capped) unless it is a known app UI
// string from the profile. Values that look like free text are reduced to
// their marker-safe prefix plus a length. The output is the fixture format
// read by tests (profiles/fixtures/<appId>/<version>/dom.json).

/**
 * @typedef {{
 *   [name: string]: string | number | number[] | Record<string, string> | Record<string, Record<string, string>> | undefined,
 *   $rect?: number[],
 *   $style?: Record<string, string>,
 *   $pseudo?: Record<string, Record<string, string>>,
 *   $omitted?: number,
 * }} FingerprintAttributes
 */
/**
 * [tag, attributes, ...text and child nodes]
 * @typedef {(string | FingerprintAttributes | FingerprintNode)[]} FingerprintNode
 */
/**
 * @typedef {object} FingerprintOptions
 * @property {Set<string>} [known] app UI strings that may stay
 * @property {string} [private] selector whose descendants' labels are redacted
 * @property {string} [opaque] extra selector kept without children
 * @property {number} [maxNodes]
 * @property {number} [maxDepth]
 * @property {number} [maxChildren]
 * @property {number} [budgetMs]
 * @property {() => number} [now]
 */
/**
 * @typedef {object} DomFingerprint
 * @property {string} format
 * @property {number} formatVersion
 * @property {number[]} viewport
 * @property {number} nodes
 * @property {boolean} truncated
 * @property {FingerprintNode[]} body
 */

export const FINGERPRINT_FORMAT = "coskin.dom-fingerprint";
const SKIP =
  "script,style,noscript,template,link,meta,[data-coskin-ui],[data-coskin-decoration],[data-coskin-transition]";
// Kept as an element, children dropped: content and embedded documents.
const OPAQUE_GENERIC =
  'svg,canvas,video,iframe,webview,textarea,input,select,pre,article,[contenteditable="true"],.monaco-editor,.cm-editor';
const KEPT_ATTRIBUTES = new Set([
  "id",
  "class",
  "role",
  "title",
  "hidden",
  "inert",
  "popover",
  "contenteditable",
  "disabled",
  "aria-label",
  "aria-hidden",
  "aria-current",
  "aria-selected",
  "aria-disabled",
  "aria-pressed",
  "aria-expanded",
  "aria-describedby",
]);
const SAFE_VALUE = /^[\w.:#=@+-]{0,64}$/;
const SAFE_TOKEN = /^[\w:/@.\-[\]#%()!,]{1,80}$/;
const STYLE_DEFAULTS = {
  position: "static",
  pointerEvents: "auto",
  visibility: "visible",
  opacity: "1",
  zIndex: "auto",
};
const PSEUDO_KEYS = [
  "position",
  "pointerEvents",
  "display",
  "visibility",
  "opacity",
  "width",
  "height",
  "left",
  "right",
  "top",
  "bottom",
  "zIndex",
];

// data-* names that carry user text (titles, labels, paths, previews).
const TEXT_ATTRIBUTE =
  /(?:^|-)(?:title|label|name|text|query|prompt|path|url|href|preview|snippet|description|content|draft)(?:-|$)/;

/**
 * A free-text value reduced to a scheme-like marker prefix ("text-editor:")
 * and its length; marker-like values (ids, enums) stay.
 */
// Thread, project and archive keys identify the user's own conversations.
const ID_LIKE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{12,}/gi;
/** @param {string} value */
export function maskIds(value) {
  return value.replace(ID_LIKE, (match) => "#" + match.length);
}
/**
 * @param {string} value
 * @param {string} [name]
 */
export function redactValue(value, name = "") {
  if (TEXT_ATTRIBUTE.test(name.replace(/^data-/, ""))) return "#" + value.length;
  if (SAFE_VALUE.test(value)) return maskIds(value);
  const prefix = /^[\w.-]{1,32}:/.exec(value)?.[0] || "";
  return prefix + "#" + (value.length - prefix.length);
}
/**
 * Placeholder text with the same trimmed emptiness and (capped) length.
 * @param {string} text
 * @param {Set<string>} known
 */
export function redactText(text, known) {
  const trimmed = text.trim();
  if (!trimmed) return "";
  if (known.has(trimmed)) return trimmed;
  return "x".repeat(Math.min(trimmed.length, 64));
}
/**
 * Class tokens that are app vocabulary (no spaces, quotes or free text), ids masked.
 * @param {string | null | undefined} value
 * @param {number} [limit]
 */
export function safeClassTokens(value, limit = 24) {
  return (value || "")
    .split(/\s+/)
    .filter((token) => SAFE_TOKEN.test(token))
    .slice(0, limit)
    .map(maskIds);
}
/**
 * An element id when it is marker-like, ids masked; otherwise undefined.
 * @param {string | null | undefined} value
 */
export function safeId(value) {
  return value && SAFE_VALUE.test(value) ? maskIds(value) : undefined;
}
/**
 * aria-label/title: a known app UI string outside private scopes, else its length.
 * @param {string} value
 * @param {Set<string>} known
 * @param {boolean} [inPrivate]
 */
export function redactLabel(value, known, inPrivate = false) {
  return !inPrivate && known.has(value.trim()) ? value : "#" + value.length;
}
/**
 * A URL reduced to scheme, host and marker-like path segments; the query and
 * fragment (routes, ids, tokens) keep only their length.
 * @param {string | null | undefined} value
 */
export function redactUrl(value) {
  if (!value) return "";
  const match = /^([a-z][a-z0-9+.-]{0,15}:)(\/\/[^/?#]*)?([^?#]*)(\?[^#]*)?(#.*)?$/i.exec(value);
  if (!match) return "#" + value.length;
  const [, scheme, host = "", path = "", query = "", fragment = ""] = match;
  const segments = path
    .split("/")
    .map((segment) => (!segment || SAFE_VALUE.test(segment) ? maskIds(segment) : "#" + segment.length));
  return (
    scheme.toLowerCase() +
    maskIds(host.length > 66 ? host.slice(0, 2) + "#" + (host.length - 2) : host) +
    segments.join("/") +
    (query ? "?#" + (query.length - 1) : "") +
    (fragment ? "#" + (fragment.length - 1) : "")
  );
}
/** @param {string} value */
export function imageKind(value) {
  if (!value || value === "none") return undefined;
  const kind = /^(?:repeating-)?(?:linear|radial|conic)-gradient\(/.exec(value);
  return kind ? kind[0] + "…)" : value.startsWith("url(") ? "url(…)" : "image";
}

/**
 * @param {Document} document page document
 * @param {FingerprintOptions} [options] { known: Set<string> of app UI strings that may stay,
 *                    private: selector whose descendants' labels are redacted,
 *                    opaque: extra selector kept without children,
 *                    maxNodes, maxDepth, maxChildren }
 * @returns {DomFingerprint}
 */
export function domFingerprint(document, options = {}) {
  const {
    known = new Set(),
    private: privateScope = "",
    opaque = "",
    maxNodes = 4000,
    // Nested arrays: each DOM level adds one JSON level, and the host parses
    // debugger replies with a 64-level limit around this payload.
    maxDepth = 40,
    maxChildren = 80,
    // A long chat makes the live DOM large; the probe is diagnostics and must
    // answer within the host's request time, so it stops at a time budget.
    budgetMs = 1500,
    now = () => (typeof performance === "object" ? performance.now() : Date.now()),
  } = options;
  const deadline = now() + budgetMs;
  const view = /** @type {Window} */ (document.defaultView);
  const opaqueSelector = opaque ? OPAQUE_GENERIC + "," + opaque : OPAQUE_GENERIC;
  let nodes = 0,
    truncated = false;
  /** @type {(el: Element, depth: number) => FingerprintNode} */
  const describe = (el, depth) => {
    nodes++;
    /** @type {FingerprintAttributes} */
    const attributes = {};
    const inPrivate = !!privateScope && !!el.closest(privateScope);
    for (const { name, value } of el.attributes) {
      if (!name.startsWith("data-") && !KEPT_ATTRIBUTES.has(name)) continue;
      if (name === "class") {
        const tokens = safeClassTokens(value);
        if (tokens.length) attributes.class = tokens.join(" ");
      } else if (name === "id") {
        const id = safeId(value);
        if (id) attributes.id = id;
      } else if (name === "aria-label" || name === "title")
        attributes[name] = redactLabel(value, known, inPrivate);
      else attributes[name] = redactValue(value, name);
    }
    const r = el.getBoundingClientRect();
    attributes.$rect = [r.left, r.top, r.width, r.height].map((n) =>
      Math.round(n),
    );
    const style = /** @type {CSSStyleDeclaration & Record<string, string>} */ (view.getComputedStyle(el));
    /** @type {Record<string, string>} */
    const computed = {};
    for (const [key, fallback] of Object.entries(STYLE_DEFAULTS))
      if (style[key] && style[key] !== fallback) computed[key] = style[key];
    if (style.display === "none" || style.display === "contents")
      computed.display = style.display;
    if (
      style.backgroundColor &&
      !["transparent", "rgba(0, 0, 0, 0)"].includes(style.backgroundColor)
    )
      computed.backgroundColor = style.backgroundColor;
    const image = imageKind(style.backgroundImage);
    if (image) computed.backgroundImage = image;
    const region =
      style.webkitAppRegion || style.getPropertyValue?.("-webkit-app-region");
    if (region === "drag") computed.webkitAppRegion = region;
    if (Object.keys(computed).length) attributes.$style = computed;
    // Only pane-sized boxes can carry a backdrop pseudo-element worth reading.
    if (r.width >= 180 && r.height >= 180) {
      /** @type {Record<string, Record<string, string>>} */
      const pseudos = {};
      for (const pseudo of ["::before", "::after"]) {
        const ps = /** @type {CSSStyleDeclaration & Record<string, string>} */ (view.getComputedStyle(el, pseudo));
        if (!ps.content || ps.content === "none" || ps.content === "normal")
          continue;
        /** @type {Record<string, string>} */
        const entry = {
          content: ['""', "''"].includes(ps.content) ? ps.content : '"x"',
        };
        for (const key of PSEUDO_KEYS) if (ps[key]) entry[key] = ps[key];
        pseudos[pseudo] = entry;
      }
      if (Object.keys(pseudos).length) attributes.$pseudo = pseudos;
    }
    /** @type {FingerprintNode} */
    const node = [el.localName || el.tagName.toLowerCase(), attributes];
    if (el.matches(opaqueSelector)) {
      if (el.children.length) attributes.$omitted = el.children.length;
      const text = el.matches("svg") ? "" : redactText(el.textContent || "", known);
      if (text) node.push(text);
      return node;
    }
    let text = "";
    for (const child of el.childNodes || [])
      if (child.nodeType === 3) text += /** @type {string} */ (child.nodeValue);
    text = redactText(text, known);
    if (text) node.push(text);
    if (depth >= maxDepth || now() > deadline) {
      if (el.children.length) attributes.$omitted = el.children.length;
      truncated ||= el.children.length > 0;
      return node;
    }
    let kept = 0;
    for (const child of el.children) {
      if (child.matches(SKIP)) continue;
      if (kept >= maxChildren || nodes >= maxNodes || now() > deadline) {
        attributes.$omitted = (attributes.$omitted || 0) + 1;
        truncated = true;
        continue;
      }
      kept++;
      node.push(describe(child, depth + 1));
    }
    return node;
  };
  /** @type {FingerprintNode[]} */
  const body = [];
  for (const child of document.body.children)
    if (!child.matches(SKIP) && nodes < maxNodes) {
      if (now() > deadline) {
        truncated = true;
        break;
      }
      body.push(describe(child, 0));
    }
  return {
    format: FINGERPRINT_FORMAT,
    formatVersion: 1,
    viewport: [view.innerWidth, view.innerHeight],
    nodes,
    truncated,
    body,
  };
}
