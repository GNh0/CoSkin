// @ts-check
// Read-only DOM fingerprint used to diagnose target discovery after an app update.
// It never mutates the page. The report is written to a diagnostics file a
// user may share, so it keeps only an allow-list of structure: attribute values
// go through the fingerprint's redaction (ids masked, free text reduced to a
// length), labels stay only when they are the app's own UI strings, page text
// becomes placeholders and URLs keep scheme, host and marker-like path parts.

import {
  domFingerprint,
  imageKind,
  maskIds,
  redactLabel,
  redactText,
  redactUrl,
  redactValue,
  safeClassTokens,
  safeId,
} from "./dom-fingerprint.js";
import { documentGeneration } from "./document-generation.js";

const MAX_STACK = 24;
const MAX_MARKED = 4;
const MAX_UNMARKED = 30;

/**
 * @param {unknown} value
 * @param {number} [length]
 */
function clip(value, length = 32) {
  const text = String(value ?? "");
  return text.length > length ? text.slice(0, length) + "…" : text;
}

/** @param {string} color */
function alpha(color) {
  if (!color || color === "transparent") return 0;
  const match = color.match(/rgba?\(([^)]+)\)/);
  if (!match) return 1;
  const parts = match[1].split(/[ ,/]+/).filter(Boolean);
  return parts.length >= 4 ? Number(parts[3]) : 1;
}

/**
 * What may leave the page about labels: the profile's UI strings outside
 * private scopes (chat rows, project lists, message content).
 * @typedef {{ known: Set<string>, private: string }} ProbePrivacy
 */
/** @type {ProbePrivacy} */
const noKnownText = { known: new Set(), private: "" };
/**
 * @param {Element} el
 * @param {ProbePrivacy} privacy
 */
const inPrivate = (el, privacy) => !!privacy.private && !!el.closest(privacy.private);
/**
 * Page text as a same-length placeholder unless it is a known UI string outside private scopes.
 * @param {Element} el
 * @param {ProbePrivacy} privacy
 * @param {number} [length]
 */
function textOf(el, privacy, length = 12) {
  const text = redactText(el.textContent || "", inPrivate(el, privacy) ? noKnownText.known : privacy.known);
  return clip(text, length);
}
/**
 * @param {Element} el
 * @param {Window} [view]
 * @param {ProbePrivacy} [privacy]
 */
export function describeElement(el, view = /** @type {Window} */ (el.ownerDocument.defaultView), privacy = noKnownText) {
  const style = view.getComputedStyle(el);
  const rect = el.getBoundingClientRect();
  const hidden = inPrivate(el, privacy);
  /** @type {Record<string, string>} */
  const data = {};
  for (const attribute of el.attributes)
    if (attribute.name.startsWith("data-") || attribute.name === "role")
      data[attribute.name] = clip(redactValue(attribute.value, attribute.name), 24);
    else if (attribute.name === "aria-label" || attribute.name === "title")
      data[attribute.name] = redactLabel(attribute.value, privacy.known, hidden);
  return {
    tag: el.tagName.toLowerCase(),
    id: safeId(el.id),
    classes: safeClassTokens(el.getAttribute("class"), 6),
    attributes: data,
    background: style.backgroundColor,
    backgroundImage: style.backgroundImage !== "none",
    opaque: alpha(style.backgroundColor) >= 0.95 || style.backgroundImage !== "none",
    opacity: style.opacity,
    zIndex: style.zIndex,
    position: style.position,
    rect: [Math.round(rect.left), Math.round(rect.top), Math.round(rect.width), Math.round(rect.height)],
    coskin: !!el.closest("[data-coskin-decoration],[data-coskin-ui]"),
  };
}

/**
 * @param {Window} view
 * @param {Element} el
 * @param {string | null} pseudo
 */
function paintOf(view, el, pseudo) {
  const style = view.getComputedStyle(el, pseudo);
  if (pseudo && (style.content === "none" || style.content === "normal")) return null;
  const color = alpha(style.backgroundColor);
  const image = style.backgroundImage !== "none";
  const blur = style.backdropFilter && style.backdropFilter !== "none";
  if (!color && !image && !blur) return null;
  return {
    pseudo: pseudo || undefined,
    background: style.backgroundColor,
    image: image ? imageKind(style.backgroundImage) : undefined,
    backdrop: blur ? style.backdropFilter : undefined,
    zIndex: style.zIndex,
    pointerEvents: style.pointerEvents,
  };
}

// Every painted box under a point, including pointer-events:none layers and
// pseudo-elements that elementsFromPoint would skip. Document order = paint order hint.
/**
 * @param {Document} document
 * @param {number} x
 * @param {number} y
 * @param {ProbePrivacy} privacy
 */
function paintAt(document, x, y, privacy) {
  const view = /** @type {Window} */ (document.defaultView);
  const out = [];
  for (const el of document.body.querySelectorAll("*")) {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0 || x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
    for (const pseudo of [null, "::before", "::after"]) {
      const paint = paintOf(view, el, pseudo);
      if (!paint) continue;
      const info = describeElement(el, view, privacy);
      out.push({ tag: info.tag, classes: info.classes.slice(0, 4), attributes: info.attributes, rect: info.rect, coskin: info.coskin, ...paint });
      if (out.length >= 40) return out;
    }
  }
  return out;
}

/**
 * @param {Document} document
 * @param {number} x
 * @param {number} y
 * @param {ProbePrivacy} privacy
 */
function stackAt(document, x, y, privacy) {
  const view = /** @type {Window} */ (document.defaultView);
  return document
    .elementsFromPoint(x, y)
    .slice(0, MAX_STACK)
    .map((el) => describeElement(el, view, privacy));
}

// App UI strings that may stay in the fingerprint, and the scopes whose
// labels are private (chat rows, project lists, message content).
/**
 * @param {Partial<import("./app-profiles.js").AppProfile> | null | undefined} profile
 * @returns {import("./dom-fingerprint.js").FingerprintOptions}
 */
export function fingerprintOptions(profile) {
  if (!profile) return {};
  const known = new Set(Object.values(profile.labels || {}).flat());
  /** @param {string} name */
  const firstSelector = (name) => /** @type {import("./locator.js").LocatorStep | undefined} */ (profile.targets?.[name]?.chain?.[0])?.selector;
  const privateScope = [
    firstSelector("sidebar.thread-row"),
    firstSelector("sidebar.project-row"),
    profile.context?.projectList,
    profile.paint?.contentMarkers,
  ]
    .filter(Boolean)
    .join(",");
  return { known, private: privateScope, opaque: profile.paint?.contentMarkers || "" };
}

/** @param {unknown} error */
const errorMessage = (error) =>
  maskIds(clip(/** @type {{ message?: unknown } | null | undefined} */ (error)?.message, 120));

/**
 * @param {Document} document
 * @param {import("./adapter.js").CodexAdapter} adapter
 */
export function probeDom(document, adapter) {
  const view = /** @type {Window} */ (document.defaultView);
  /** @type {Record<string, number | string>} */
  const targets = {};
  /** @type {{ target: string, el: Element }[]} */
  let discovered = [];
  // Discovery reads layout through a per-pass snapshot; outside a render pass it has none.
  const finish = adapter.paintDiscovery.beginPass();
  try {
    discovered = adapter.discover();
  } catch (error) {
    targets.error = errorMessage(error);
  } finally {
    finish();
  }
  for (const entry of discovered) targets[entry.target] = (/** @type {number} */ (targets[entry.target]) || 0) + 1;
  /** @type {import("./dom-fingerprint.js").DomFingerprint | { error: string } | null} */
  let fingerprint = null;
  const options = fingerprintOptions(adapter.profile);
  /** @type {ProbePrivacy} */
  const privacy = { known: options.known || new Set(), private: options.private || "" };
  /** @param {Element} el */
  const describe = (el) => describeElement(el, view, privacy);
  try {
    fingerprint = domFingerprint(document, options);
  } catch (error) {
    fingerprint = { error: errorMessage(error) };
  }
  /** @type {unknown} */
  let locator = null;
  try {
    locator = adapter.locatorHealth?.() ?? null;
  } catch (error) {
    locator = { error: errorMessage(error) };
  }

  const mains = discovered.filter((entry) => entry.target === "main.surface").map((entry) => entry.el);
  const width = view.innerWidth;
  const height = view.innerHeight;
  const points = mains.length
    ? mains.map((el) => {
        const r = el.getBoundingClientRect();
        return [r.left + r.width / 2, r.top + r.height / 2];
      })
    : [[width * 0.7, height * 0.5]];
  // Pane header band, just below the window title bar.
  points.push([width * 0.6, 55], [width * 0.6, 105]);

  const aside = document.querySelector("aside") || document.body;
  const rows = [...aside.querySelectorAll('a[href],button,[role="button"],[role="link"],[role="treeitem"],[role="option"]')]
    .filter((el) => (el.textContent || "").trim().length > 0)
    .slice(0, 80);
  const marked = rows.filter((el) => el.closest("[data-app-action-sidebar-thread-row]"));
  const unmarked = rows.filter((el) => !el.closest("[data-app-action-sidebar-thread-row]"));
  /** @param {Element} el */
  const row = (el) => ({
    ...describe(el),
    text: textOf(el, privacy),
    svgs: el.querySelectorAll("svg").length,
    decorated: !!el.querySelector("[data-coskin-decoration]") || !!el.closest("[data-coskin-decoration]"),
    ancestors: (() => {
      const chain = [];
      for (let node = el.parentElement; node && node !== aside && chain.length < 5; node = node.parentElement)
        chain.push(describe(node));
      return chain;
    })(),
  });
  /** @param {Element} node */
  const rect = (node) => {
    const r = node.getBoundingClientRect();
    return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)];
  };
  /** @param {Element} node */
  const classes = (node, limit = 6) => safeClassTokens(node.getAttribute("class"), limit).join(" ");
  // Names of the inline style properties only; their values may carry URLs.
  /** @param {Element} node */
  const inlineProperties = (node) =>
    (node.getAttribute("style") || "")
      .split(";")
      .map((declaration) => declaration.split(":")[0].trim())
      .filter((name) => /^-{0,2}[a-zA-Z][\w-]{0,63}$/.test(name))
      .slice(0, 16)
      .join(" ");
  /** @param {string} name */
  const firstSelector = (name) =>
    /** @type {import("./locator.js").LocatorStep | undefined} */ (adapter.profile?.targets?.[name]?.chain?.[0])?.selector;
  const threadRowSelector = firstSelector("sidebar.thread-row");
  const projectRowSelector = firstSelector("sidebar.project-row");

  return {
    url: redactUrl(document.location?.href),
    document: documentGeneration,
    viewport: [width, height],
    targets,
    locator,
    fingerprint,
    mainStacks: points.map(([x, y]) => ({ point: [Math.round(x), Math.round(y)], stack: stackAt(document, x, y, privacy), paint: paintAt(document, x, y, privacy) })),
    coskinLayers: [...document.querySelectorAll("[data-coskin-layer]")].slice(0, 30).map((el) => {
      const style = view.getComputedStyle(el);
      const owner = el.closest("[data-coskin-decoration]");
      return {
        layer: clip(redactValue(el.getAttribute("data-coskin-layer") || "", "data-coskin-layer"), 24),
        owner: owner ? describe(owner).attributes : null,
        ownerParent: owner?.parentElement ? describe(owner.parentElement).attributes : null,
        rect: rect(el),
        background: style.backgroundColor,
        image: imageKind(style.backgroundImage),
        opacity: style.opacity,
        display: style.display,
        visibility: style.visibility,
        mixBlend: style.mixBlendMode,
        children: [...el.children].slice(0, 6).map((child) => {
          const cs = view.getComputedStyle(child);
          return {
            tag: child.tagName.toLowerCase(),
            rect: rect(child),
            opacity: cs.opacity,
            display: cs.display,
            visibility: cs.visibility,
            background: cs.backgroundColor,
            image: imageKind(cs.backgroundImage),
            canvas: child.tagName === "CANVAS" ? [/** @type {HTMLCanvasElement} */ (child).width, /** @type {HTMLCanvasElement} */ (child).height] : undefined,
            video: child.tagName === "VIDEO" ? { ready: /** @type {HTMLVideoElement} */ (child).readyState, paused: /** @type {HTMLVideoElement} */ (child).paused, src: !!(/** @type {HTMLVideoElement} */ (child)).currentSrc } : undefined,
          };
        }),
      };
    }),
    navigation: {
      rails: [...document.querySelectorAll("nav")].slice(0, 6).map((el) => ({
        ...describe(el),
        buttons: el.querySelectorAll("button").length,
      })),
      destinations: [...document.querySelectorAll("[data-sidebar-destination]")].slice(0, 12).map((el) => ({
        ...describe(el),
        text: textOf(el, privacy),
        ancestors: (() => {
          const chain = [];
          for (let node = el.parentElement; node && chain.length < 6; node = node.parentElement)
            chain.push(describe(node));
          return chain;
        })(),
      })),
    },
    dialogs: (() => {
      const all = [...document.querySelectorAll('[role="dialog"]')];
      const shown = all.filter((el) => el.checkVisibility?.() ?? el.getClientRects().length > 0);
      return {
        total: all.length,
        visible: shown.length,
        samples: [...shown, ...all.filter((el) => !shown.includes(el))].slice(0, 3).map((el) => ({
          ...describe(el),
          visible: shown.includes(el),
          parent: el.parentElement ? describe(el.parentElement) : null,
        })),
      };
    })(),
    media: [.../** @type {NodeListOf<HTMLVideoElement>} */ (document.querySelectorAll("[data-coskin-decoration] video,[data-coskin-ui] video"))].map((video) => {
      const r = video.getBoundingClientRect();
      return {
        layer: clip(redactValue(video.closest("[data-coskin-layer]")?.getAttribute("data-coskin-layer") || "", "data-coskin-layer"), 24),
        box: [Math.round(r.width), Math.round(r.height)],
        source: [video.videoWidth, video.videoHeight],
        paused: video.paused,
        connected: video.isConnected,
        src: clip(redactUrl(video.currentSrc), 60),
      };
    }),
    canvases: document.querySelectorAll("[data-coskin-decoration] canvas").length,
    // The app's own policy text: ids masked, length bounded.
    csp: [...document.querySelectorAll('meta[http-equiv="Content-Security-Policy" i]')].map((meta) => clip(maskIds(meta.getAttribute("content") || ""), 600)),
    decorations: [...document.querySelectorAll("[data-coskin-decoration]")].slice(0, 60).map((root) => {
      const host = root.parentElement;
      const border = /** @type {HTMLElement | null} */ (root.querySelector('[data-coskin-layer="border"]'));
      const bs = border ? getComputedStyle(border) : null;
      return {
        host: host ? `${host.tagName.toLowerCase()} ${[...host.attributes].map((a) => a.name).filter((n) => n.startsWith("data-app-action") || n.startsWith("data-sidebar")).slice(0, 3).join(" ")}` : null,
        rect: rect(root),
        radius: getComputedStyle(root).borderRadius,
        border: bs && bs.borderTopStyle !== "none" ? `${bs.borderTopWidth} r=${bs.borderRadius} inset=${/** @type {HTMLElement} */ (border).style.inset}` : null,
      };
    }),
    // Leading-icon geometry of the first visible thread rows: where the theme
    // icon sits against the native glyphs and text (geometry only, no text).
    threadRows: (threadRowSelector ? [...document.querySelectorAll(threadRowSelector)] : [])
      .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.top >= 120 && r.bottom <= innerHeight - 40; })
      .slice(0, 12)
      .map((el) => {
        const style = getComputedStyle(el);
        const text = [...el.querySelectorAll("*")].find((node) => !node.closest("[data-coskin-decoration]") && !node.children.length && (node.textContent || "").trim());
        const chain = [];
        for (let node = /** @type {Element | null | undefined} */ (text); node && node !== el && chain.length < 6; node = node.parentElement) {
          const s = getComputedStyle(node);
          chain.push({ tag: node.tagName.toLowerCase(), rect: rect(node), pad: s.paddingInlineStart, margin: s.marginInlineStart, gap: s.columnGap, display: s.display });
        }
        return {
          attrs: [...el.attributes].map((a) => a.name).filter((n) => n.startsWith("data-") || n === "role").join(" "),
          tag: el.tagName.toLowerCase(),
          rect: rect(el),
          pad: style.paddingInlineStart,
          inlinePad: /** @type {HTMLElement} */ (el).style.paddingInlineStart,
          display: style.display,
          icon: (() => { const icon = el.querySelector(':scope > [data-coskin-decoration] > [data-coskin-layer="icon"]'); return icon ? rect(icon) : null; })(),
          svgs: [...el.querySelectorAll("svg")].filter((svg) => !svg.closest("[data-coskin-decoration]")).slice(0, 4).map(rect),
          text: text ? { rect: rect(text), chain } : null,
        };
      }),
    // Project rows by the profile's row marker or project list (never by name).
    projectRows: [
      ...(projectRowSelector ? document.querySelectorAll(projectRowSelector) : []),
      ...(adapter.profile?.context?.projectList ? document.querySelectorAll(adapter.profile.context.projectList) : []),
    ]
      .filter((el) => { const r = el.getBoundingClientRect(); return r.top >= 120 && r.bottom <= innerHeight - 40; })
      .slice(0, 3)
      .map((el) => {
      /** @param {Element} node */
      const box = (node) => {
        const style = getComputedStyle(node);
        return {
          tag: node.tagName.toLowerCase(),
          cls: classes(node, 12),
          rect: rect(node),
          radius: style.borderRadius,
          border: style.borderTopWidth !== "0px" || style.borderBottomWidth !== "0px" ? `${style.borderTop} | ${style.borderBottom}` : undefined,
          outline: style.outlineStyle !== "none" ? style.outline : undefined,
          shadow: style.boxShadow !== "none" ? clip(style.boxShadow, 60) : undefined,
          background: style.backgroundColor,
          inline: inlineProperties(node),
        };
      };
      const ancestors = [];
      for (let node = el.parentElement, depth = 0; node && depth < 4; node = node.parentElement, depth++) ancestors.push({ attrs: [...node.attributes].map((a) => a.name).filter((n) => n.startsWith("data-") || n === "role").join(" "), ...box(node) });
      const decoration = el.querySelector(":scope > [data-coskin-decoration]");
      return {
        row: { attrs: [...el.attributes].map((a) => a.name).filter((n) => n.startsWith("data-") || n === "role").join(" "), ...box(el) },
        ancestors,
        decoration: decoration ? [box(decoration), ...[...decoration.children].map((layer) => ({ layer: clip(redactValue(layer.getAttribute("data-coskin-layer") || "", "data-coskin-layer"), 24), ...box(layer) }))] : null,
        anyDecoration: [...el.querySelectorAll("[data-coskin-decoration]")].length,
        atEdge: [-1, 0, 1, 15, 29, 30, 31].map((dy) => {
          const r = el.getBoundingClientRect();
          return [dy, document.elementsFromPoint(r.left + 160, r.top + dy).slice(0, 6).map((/** @type {Element} */ node) => {
            const st = getComputedStyle(node);
            return `${node.tagName.toLowerCase()}${node.hasAttribute("data-coskin-layer") ? "[layer]" : ""}${node.hasAttribute("data-coskin-decoration") ? "[deco]" : ""} ${clip(classes(node, 4), 30)} bt=${st.borderTopWidth} ${st.borderTopColor} bb=${st.borderBottomWidth} r=${st.borderRadius} bg=${st.backgroundColor} img=${imageKind(st.backgroundImage) || "none"} sh=${clip(st.boxShadow, 40)}`;
          })];
        }),
        // Generated content is page text: only whether it is empty.
        pseudo: ["::before", "::after"].map((p) => { const st = getComputedStyle(el, p); return st.content === "none" ? null : `${p} ${['""', "''", "normal"].includes(st.content) ? st.content : '"x"'} ${st.borderTop} ${st.borderRadius} ${st.inset}`; }).filter(Boolean),
        children: [...el.children].filter((child) => !child.hasAttribute("data-coskin-decoration")).slice(0, 4).map(box),
      };
    }),
    chatRows: [...document.querySelectorAll("[data-sidebar-archive-chatgpt-id]")].slice(0, 2).map((el) => {
      /** @typedef {ReturnType<typeof describeElement> & { text?: string, svg?: true, children?: ProbeTree[] }} ProbeTree */
      /** @type {(node: Element, depth: number) => ProbeTree} */
      const tree = (node, depth) => ({
        ...describe(node),
        // Chat rows are private: placeholders only, even for known strings.
        text: node.children.length ? undefined : clip(redactText(node.textContent || "", noKnownText.known), 10),
        svg: node.tagName === "svg" || undefined,
        children: depth > 0 ? [...node.children].slice(0, 5).map((child) => tree(child, depth - 1)) : undefined,
      });
      return tree(el, 5);
    }),
    sidebar: {
      threadRowMarkers: threadRowSelector ? document.querySelectorAll(threadRowSelector).length : 0,
      interactiveRows: rows.length,
      marked: marked.slice(0, MAX_MARKED).map(row),
      unmarked: unmarked.slice(0, MAX_UNMARKED).map(row),
    },
  };
}
