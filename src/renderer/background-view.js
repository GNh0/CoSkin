// @ts-check
import { NativePaintScope } from "./native-paint.js";
import { appearanceText } from "./appearance-messages.js";
import { codexProfile, defaultPaint as paint, selectors } from "./profile-selectors.js";

// Titlebar, Home hero and suggestion hooks, plus the Codex greeting strings,
// come from the app profile (paint, labels["home.greeting"], patterns).
export const titlebarSelector = paint.titlebarView;
const greetings = new Set(codexProfile.labels["home.greeting"] || []);
const greetingPatterns = (codexProfile.patterns["home.greeting"] || []).map(
  (source) => new RegExp(source),
);
const protectedGreeting = selectors(
  '[data-coskin-ui],[data-coskin-decoration],article,pre,iframe,webview,[role="dialog"],[role="menu"],.monaco-editor,.cm-editor,[contenteditable="true"]',
  paint.greetingProtect,
);
export const nativeGreetingSelector = paint.nativeGreeting;
export const homeSuggestionSelector = paint.homeSuggestion;
export const greetingHeadingSelector = selectors(
  'h1,h2,h3,[role="heading"],p',
  paint.greetingMarkers,
  nativeGreetingSelector,
);
const greetingInputs = 'input,textarea,select,form,[contenteditable="true"]';
const greetingIcons = selectors("svg", paint.greetingIcon);
/** @param {Element} element */
function isGreeting(element) {
  const text = (element.textContent || "").trim().replace(/\s+/g, " ");
  return (
    greetings.has(text) ||
    greetingPatterns.some((pattern) => pattern.test(text))
  );
}
/** @param {MutationRecord} record */
export function greetingMutationNeedsDiscovery(record) {
  const element =
    record.target.nodeType === 1
      ? /** @type {Element} */ (record.target)
      : record.target.parentElement;
  if (!element || element.closest(protectedGreeting)) return false;
  const candidate = element.closest(
    greetingHeadingSelector + "," + homeSuggestionSelector,
  );
  return !!(
    candidate &&
    (candidate.matches(
      selectors(
        nativeGreetingSelector,
        homeSuggestionSelector,
        'h1,h2,h3,[role="heading"]',
        paint.greetingMarkers,
      ),
    ) ||
      ((candidate.textContent || "").length <= 350 && isGreeting(candidate)))
  );
}
/**
 * @param {ParentNode} root
 * @returns {Set<Element>}
 */
export function greetingElements(root) {
  /** @type {Set<Element>} */
  const result = new Set();
  const candidates = new Set(
    root.querySelectorAll(selectors(paint.greetingMarkers, greetingHeadingSelector)),
  );
  // Some project prompts use div/span next to a decorative icon instead of a heading.
  // Inspect nearby siblings, rather than traversing every conversation text node.
  for (const icon of root.querySelectorAll(greetingIcons)) {
    if (icon.closest(protectedGreeting + ',button,[role="button"]')) continue;
    let parent = icon.parentElement;
    for (
      let depth = 0;
      parent && depth < 3;
      depth++, parent = parent.parentElement
    ) {
      if (parent.closest(protectedGreeting)) break;
      for (const child of parent.children)
        if (!child.matches("svg") && isGreeting(child)) candidates.add(child);
    }
  }
  for (const element of candidates) {
    if (element.closest(protectedGreeting)) continue;
    const nativeHeading = element.matches(nativeGreetingSelector);
    if (
      element.querySelector(greetingInputs) ||
      (!nativeHeading && element.querySelector('button,[role="button"]'))
    )
      continue;
    if (
      element.matches(paint.greetingMarkers) &&
      !element.querySelector('input,textarea,button,[contenteditable="true"]')
    ) {
      result.add(element);
    } else if (nativeHeading || isGreeting(element)) {
      result.add(element);
      // The current project hero has a nested project selector button. Only
      // that heading's control is part of the greeting; nearby controls remain protected.
      for (
        let parent = element.parentElement, depth = 0;
        parent && depth < 3;
        parent = parent.parentElement, depth++
      ) {
        if (
          parent.closest(protectedGreeting) ||
          parent.querySelector(greetingInputs) ||
          [...parent.querySelectorAll('button,a,[role="button"]')].some(
            (control) => !element.contains(control),
          )
        )
          break;
        for (const icon of parent.querySelectorAll(greetingIcons))
          if (!icon.closest('button,a,[role="button"]')) result.add(icon);
      }
      const screen = element.closest(paint.homeScreen);
      if (screen)
        for (const candidate of screen.querySelectorAll(
          homeSuggestionSelector,
        )) {
          const row = candidate.closest(paint.homeSuggestionRow) || candidate;
          if (!row.closest(protectedGreeting)) result.add(row);
        }
    }
  }
  // The Home list and hero mount independently. Its exact native row contract
  // inside the new-tab screen is enough to hide a suggestion before the hero arrives.
  for (const candidate of root.querySelectorAll(homeSuggestionSelector)) {
    const row = candidate.closest(paint.homeSuggestionRow) || candidate;
    if (
      row.closest(paint.newTab) &&
      !row.closest(protectedGreeting)
    )
      result.add(row);
  }
  // A tooltip can live in a portal outside the Home main. Hide only descriptions
  // explicitly linked to the opening elements, never unrelated menus/tooltips.
  /** @type {Set<string | null>} */
  const descriptions = new Set();
  for (const element of result)
    for (const control of [
      element,
      ...element.querySelectorAll("[aria-describedby]"),
    ])
      for (const id of (control.getAttribute("aria-describedby") || "").split(
        /\s+/,
      ))
        if (id) descriptions.add(id);
  for (const tooltip of root.querySelectorAll('[role="tooltip"]'))
    if (descriptions.has(tooltip.getAttribute("id"))) result.add(tooltip);
  return result;
}
export class GreetingVisibility {
  constructor() {
    this.scope = new NativePaintScope();
    /** @type {Set<Element>} */
    this.elements = new Set();
  }
  /**
   * @param {boolean} hidden
   * @param {ParentNode} [root]
   */
  refresh(hidden, root = document) {
    const next = hidden ? greetingElements(root) : new Set();
    for (const element of this.elements)
      if (!next.has(element)) this.scope.release(element);
    for (const element of next) this.scope.set(element, "visibility", "hidden");
    this.elements = next;
  }
  dispose() {
    this.scope.dispose();
    this.elements.clear();
  }
}

/** @returns {HTMLElement | null} */
function nativeTitlebar() {
  /** @type {Set<HTMLElement>} */
  const candidates = new Set(document.querySelectorAll(titlebarSelector));
  // New layouts can use an unmarked div for the native menu/titlebar.
  // A semantic menubar plus a bounded draggable ancestor identifies that row without a fixed coordinate.
  for (const menu of document.querySelectorAll('[role="menubar"]')) {
    let ancestor = menu.parentElement;
    for (
      let depth = 0;
      ancestor && depth < 4;
      depth++, ancestor = ancestor.parentElement
    ) {
      const style = getComputedStyle(ancestor);
      if (
        (/** @type {CSSStyleDeclaration & { webkitAppRegion?: string }} */ (style).webkitAppRegion ||
          style.getPropertyValue?.("-webkit-app-region")) === "drag"
      )
        candidates.add(ancestor);
    }
  }
  return (
    [...candidates].find((element) => {
      if (
        element.closest(
          '[hidden],[inert],[aria-hidden="true"],[data-coskin-ui],[data-coskin-decoration]',
        )
      )
        return false;
      const r = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return (
        style.display !== "none" &&
        !["hidden", "collapse"].includes(style.visibility) &&
        Number(style.opacity) !== 0 &&
        r.width > innerWidth * 0.6 &&
        r.top < 8 &&
        r.bottom > 0 &&
        r.height >= 16 &&
        r.height <= 72
      );
    }) || null
  );
}
/**
 * A rendered decoration as BackgroundView uses it (see decoration-manager.js).
 * @typedef {{
 *   root: HTMLElement,
 *   target: { target: string },
 *   style?: any,
 *   layers?: Record<string, HTMLElement | undefined>,
 *   players: Map<string, import("./media.js").MediaPlayer>,
 *   cancel(): void,
 * }} BackgroundViewDecoration
 */
/**
 * The Controller members BackgroundView uses.
 * @typedef {{
 *   decorations: Map<unknown, BackgroundViewDecoration>,
 *   disposed?: boolean,
 *   request: (op: string, data?: object) => Promise<any>,
 *   render(): unknown,
 * }} BackgroundViewController
 */
export class BackgroundView {
  /** @param {BackgroundViewController} controller */
  constructor(controller) {
    this.c = controller;
    this.active = false;
    // A reloaded shell may inherit native views hidden by its old controller.
    /** @type {boolean | null} */
    this.nativeActive = null;
    this.nativeTask = Promise.resolve();
    this.scope = new NativePaintScope();
    this.foregroundScope = new NativePaintScope();
    /** @type {Map<HTMLElement, boolean>} */
    this.inert = new Map();
    this.abort = new AbortController();
    this.button = document.createElement("button");
    this.button.type = "button";
    this.button.dataset.coskinUi = "";
    this.button.dataset.coskinBackgroundView = "";
    Object.assign(this.button.style, {
      flex: "0 0 auto",
      marginInlineStart: "auto",
      marginInlineEnd: "8px",
      height: "28px",
      padding: "0 10px",
      border: "1px solid #ffffff24",
      borderRadius: "6px",
      color: "inherit",
      background: "#88888818",
      fontSize: "12px",
      cursor: "pointer",
      whiteSpace: "nowrap",
      webkitAppRegion: "no-drag",
    });
    this.button.addEventListener(
      "pointerdown",
      () => {
        if (!this.active)
          /** @type {Element | null | undefined} */
          this.focus = document.activeElement;
      },
      { signal: this.abort.signal },
    );
    this.button.addEventListener("click", () => this.toggle(), {
      signal: this.abort.signal,
    });
    document.addEventListener(
      "keydown",
      (event) => {
        if (this.active && event.key === "Escape") {
          event.preventDefault();
          event.stopImmediatePropagation();
          this.toggle(false);
        } else if (event.altKey && event.shiftKey && event.code === "KeyB") {
          event.preventDefault();
          this.toggle();
        }
      },
      { capture: true, signal: this.abort.signal },
    );
    navigator.windowControlsOverlay?.addEventListener(
      "geometrychange",
      () => this.refresh(),
      { signal: this.abort.signal },
    );
  }
  get background() {
    const choices = [...this.c.decorations.values()].filter(
      (dec) => dec.root.isConnected && dec.style?.background?.image,
    );
    return (
      choices.find((dec) => dec.target.target === "app.background") ||
      choices.find((dec) => dec.target.target === "main.surface") ||
      null
    );
  }
  get available() {
    return !!this.background && !this.c.disposed;
  }
  toggle(value = !this.active) {
    if (value && !this.available) return false;
    if (value === this.active) return true;
    const started = performance.now();
    if (value) this.focus ??= document.activeElement;
    this.active = value;
    this.refresh();
    if (!value) {
      this.c.render();
      if (
        this.focus?.isConnected &&
        (document.activeElement === this.button ||
          document.activeElement === document.body)
      )
        /** @type {HTMLElement} */ (this.focus).focus({ preventScroll: true });
      this.focus = null;
    }
    this.lastToggle = {
      active: value,
      totalMs: Math.round(performance.now() - started),
    };
    return true;
  }
  syncNative() {
    if (this.nativeActive === this.active || !this.c.request) return;
    const active = this.active;
    this.nativeActive = active;
    // Preserve toggle order, including Esc and disposal during a pending hide.
    this.nativeTask = this.nativeTask
      .then(() =>
        active && this.c.disposed
          ? null
          : this.c.request("background-view", { active }),
      )
      .then((result) => {
        this.nativeSupported = result?.supported === true;
        this.nativeViews = result?.views ?? 0;
        this.nativeError = null;
      })
      .catch((error) => {
        this.nativeError = error.message;
        console.warn("CoSkin background-only browser visibility:", error);
      });
  }
  restoreForeground() {
    this.scope.dispose();
    this.foregroundScope.dispose();
    for (const [element, previous] of this.inert)
      if (element.inert === true) element.inert = previous;
    this.inert.clear();
    /** @type {HTMLElement | null | undefined} */
    this.lifted = null;
  }
  diagnostics() {
    const hosts = [
      ...document.querySelectorAll(selectors(paint.embeddedHost, "webview,iframe")),
    ];
    /** @param {Element} element */
    const hidden = (element) => {
      for (let node = /** @type {Element | null} */ (element); node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.display === "none" || style.opacity === "0") return true;
      }
      return ["hidden", "collapse"].includes(
        getComputedStyle(element).visibility,
      );
    };
    return {
      active: this.active,
      embeddedHosts: hosts.length,
      hiddenEmbeddedHosts: hosts.filter(hidden).length,
      nativeSupported: this.nativeSupported ?? null,
      nativeViews: this.nativeViews ?? 0,
      nativeError: this.nativeError ?? null,
    };
  }
  /** @param {HTMLElement | null} header */
  refreshButton(header) {
    const label = appearanceText(this.active ? "restore" : "backgroundOnly");
    const title =
      appearanceText(this.active ? "restoreHelp" : "backgroundOnly") +
      " · Alt+Shift+B";
    if (this.button.textContent !== label) this.button.textContent = label;
    if (this.button.title !== title) this.button.title = title;
    const pressed = String(this.active),
      disabled = !this.available;
    if (this.button.getAttribute("aria-pressed") !== pressed)
      this.button.setAttribute("aria-pressed", pressed);
    if (this.button.disabled !== disabled) this.button.disabled = disabled;
    const style = /** @type {CSSStyleDeclaration} */ (header && getComputedStyle(header)); // Read only when header exists.
    if (
      !header ||
      !["flex", "inline-flex"].includes(style.display) ||
      !["row", "row-reverse"].includes(style.flexDirection)
    ) {
      this.button.remove();
      return;
    }
    // Participate in the existing horizontal flow. Never reserve a fixed X coordinate.
    const controls = header.querySelector(paint.windowControls);
    let before = controls;
    while (before && before.parentElement !== header)
      before = before.parentElement;
    if (
      this.button.parentElement !== header ||
      this.button.nextElementSibling !== before
    )
      header.insertBefore(this.button, before);
    const rect = this.button.getBoundingClientRect();
    const area = navigator.windowControlsOverlay?.visible
      ? navigator.windowControlsOverlay.getTitlebarAreaRect()
      : null;
    const right = area ? area.x + area.width : innerWidth;
    if (
      header.scrollWidth > header.clientWidth ||
      rect.right > right ||
      rect.width < 24
    )
      this.button.remove();
  }
  refresh() {
    const header = nativeTitlebar();
    this.titlebar = header;
    const dec = this.background;
    if (this.active && !dec) this.active = false;
    this.syncNative();
    this.refreshButton(header);
    if (!this.active) {
      if (this.lifted) this.restoreForeground();
      return;
    }
    if (!dec) return; // Unreachable: an active view without a background was reset above.
    if (this.lifted && this.lifted !== dec.root) this.restoreForeground();
    this.lifted = dec.root;
    const area = navigator.windowControlsOverlay?.visible
      ? navigator.windowControlsOverlay.getTitlebarAreaRect()
      : null;
    const top = Math.max(
      0,
      header?.getBoundingClientRect().bottom ||
        (area ? area.y + area.height : 0),
    );
    for (const [key, value] of Object.entries({
      position: "fixed",
      left: "0",
      right: "0",
      bottom: "0",
      top: `${top}px`,
      "z-index": "2147483000",
      "border-radius": "0",
      "pointer-events": "auto",
      "background-color": dec.style.background.color || "#171b24",
    }))
      this.scope.set(dec.root, key, value);
    // The fixed root already begins below the native controls. Reusing the
    // normal app layer's titlebar clip would cut that inset from the image a second time.
    if (dec.layers?.background)
      this.scope.set(dec.layers.background, "clip-path", "none");
    const preserve = [dec.root, header, this.button].filter(Boolean);
    const covered = new Set();
    /** @param {HTMLElement} element */
    const release = (element) => {
      this.foregroundScope.release(element);
      if (this.inert.has(element)) {
        if (element.inert === true) element.inert = /** @type {boolean} */ (this.inert.get(element));
        this.inert.delete(element);
      }
    };
    /** @param {HTMLElement} element */
    const cover = (element) => {
      if (
        preserve.includes(element) ||
        ["SCRIPT", "STYLE", "LINK"].includes(element.tagName)
      ) {
        release(element);
        return;
      }
      if (preserve.some((node) => element.contains(node))) {
        release(element);
        for (const child of element.children) cover(/** @type {HTMLElement} */ (child));
        return;
      }
      covered.add(element);
      this.foregroundScope.set(element, "visibility", "hidden");
      // Embedded browser hosts explicitly set visibility:visible below this
      // root. Opacity also hides their composited content without resizing,
      // detaching or navigating the webview, and restores through the same scope.
      this.foregroundScope.set(element, "opacity", "0");
      if (!this.inert.has(element)) this.inert.set(element, element.inert);
      element.inert = true;
    };
    for (const child of document.body.children) cover(/** @type {HTMLElement} */ (child));
    for (const element of this.inert.keys())
      if (!covered.has(element)) release(element);
    // The original decoder/canvas remains in place; fit it within the area below native controls.
    dec.players.get("background")?.setViewportTop(0);
    for (const player of dec.players.values()) player.resize();
    for (const other of this.c.decorations.values())
      if (other !== dec) {
        other.cancel();
        for (const player of other.players.values()) player.setPlaying(false);
      }
  }
  dispose() {
    this.active = false;
    this.syncNative();
    this.restoreForeground();
    this.abort.abort();
    this.button.remove();
  }
}
