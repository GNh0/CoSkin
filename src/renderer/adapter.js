// @ts-check
import { nativeControlNames } from "./adapter-labels.js";
import { contentTopOf } from "./shell-geometry.js";
import { discoverPaintSources } from "./adapter-paint.js";
import { featurePageContentRoots } from "./page-surfaces.js";
import { navigationDestinations } from "../core/navigation-targets.js";
import { AppCompatibility } from "./app-compatibility.js";
import { latestAppProfile } from "./app-profiles.js";
import { PaintDiscoverySession } from "./surface-discovery.js";
import { discoverMessageSurfaces } from "./component-discovery.js";
import {
  Locator,
  dialogOpen,
  headerIconButton as profileHeaderIconButton,
  itemOf,
} from "./locator.js";
export { dialogOpen };
// DOM hooks live in the app profile (profiles/openai.codex.desktop/*.json); the
// module-level helpers below use the latest bundled profile.
const defaultProfile = latestAppProfile("openai.codex.desktop");
const threadRowSpec = defaultProfile.targets["sidebar.thread-row"];
// Codex 26.1209 lists ChatGPT project conversations beside local threads. Those rows
// carry only an archive id, so they get a namespaced item id instead of the thread marker.
export const threadRowSelector = /** @type {import("./locator.js").LocatorStep} */ (
  threadRowSpec.chain[0]
).selector;
// The open hover card's host stays 0x0 (its content is positioned), so size
// says nothing; whether it renders at all is what tells open from closed.
// Clicks that take Codex somewhere else: the old icon rail, the 26.1209 sidebar
// destinations and a thread's title button (not its pin/archive buttons).
const navigationSelector = defaultProfile.selectors["navigation.click"];
// Named controls, in discovery order.
const namedTargets = [
  "navigation.search",
  "navigation.new-thread",
  "composer.send",
  "composer.stop",
];
/**
 * One discovered paint target.
 * @typedef {object} DiscoveredTarget
 * @property {string} target
 * @property {Element} el
 * @property {string | null} item
 * @property {Record<string, string | null>} context
 * @property {((retained: Map<Element, import("./adapter-paint.js").PaintSource>) => import("./adapter-paint.js").PaintSource[]) | undefined} paintSources
 */
/** @typedef {{ el: Element, item: string | null, context: Record<string, string | null> }} HoveredThread */
/** @typedef {{ at: number, pageOpen: boolean, missing: string[], ambiguous: string[], fallback: string[] }} HealthEntry */
/** @typedef {import("./locator.js").LocatorHeuristic} LocatorHeuristic */
/** @type {Record<string, LocatorHeuristic>} */
const staticHeuristics = {
  featurePageContent: (scope) => featurePageContentRoots(scope),
};
/**
 * The native control a click navigates with, or null.
 * @param {EventTarget | null} node
 * @param {readonly string[]} [newThreadNames]
 * @returns {Element | null}
 */
export function nativeNavigationTarget(node, newThreadNames = nativeControlNames["navigation.new-thread"] || []) {
  if (!(node instanceof Element) || node.closest("[data-coskin-ui]")) return null;
  const target = node.closest(navigationSelector);
  if (target) return target;
  const button = node.closest("button");
  return button && (newThreadNames.includes(/** @type {string} */ (button.getAttribute("aria-label"))) || newThreadNames.includes(/** @type {string} */ (button.getAttribute("title"))))
    ? button
    : null;
}
/**
 * The header icon button the CoSkin entry follows when the search label is unknown.
 * @param {ParentNode | null | undefined} sidebar
 * @param {Element[]} buttons
 */
export function headerIconButton(sidebar, buttons) {
  return profileHeaderIconButton(
    sidebar,
    buttons,
    defaultProfile.selectors["sidebar.nav-list"],
  );
}
/** @param {Element} row */
export function threadRowId(row) {
  return itemOf(row, /** @type {import("./locator.js").ItemSpec[]} */ (threadRowSpec.item));
}
// The profile's primary tier only: these helpers report what the verified
// hooks find, without fallbacks.
/**
 * @param {ParentNode} document
 * @param {import("./locator.js").LocatorProfile} [profile]
 */
export function visibleMainSurfaces(document, profile = defaultProfile) {
  return new Locator(document, profile, { heuristics: staticHeuristics }).resolve(
    "main.surface",
    { primaryOnly: true },
  ).candidates;
}
/**
 * @param {ParentNode} document
 * @param {import("./locator.js").LocatorProfile} [profile]
 */
export function visibleComposerSurfaces(document, profile = defaultProfile) {
  return new Locator(document, profile, { heuristics: staticHeuristics }).resolve(
    "composer.surface",
    { primaryOnly: true },
  ).candidates;
}
// Discover supported DOM markers at runtime. Themes cannot supply selectors;
// the host still verifies the signed original application and page identity.

export class CodexAdapter {
  /**
   * @param {Document} document
   * @param {string} [version]
   * @param {import("./app-compatibility.js").CompatibilityHotfix | null} [hotfix] signed compatibility hotfix from the host
   */
  constructor(document, version = "unknown", hotfix = null) {
    this.document = document;
    this.version = version;
    this.compatibility = new AppCompatibility(version, hotfix);
    this.paintDiscovery = new PaintDiscoverySession();
    /** @type {Element | null} */
    this.pageWorkspace = null;
    this.healthRevision = 0;
    /** @type {HealthEntry[]} */
    this.healthHistory = [];
    this.supportedTargets = [
      "app.background",
      "main.surface",
      "message.surface",
      "summary.surface",
      "sidebar.surface",
      "navigation.bar",
      ...navigationDestinations.map(([, target]) => target),
      "navigation.search",
      "navigation.new-thread",
      "sidebar.thread-row",
      "sidebar.project-row",
      "composer.surface",
      "composer.send",
      "composer.stop",
      "dialog.surface",
      "sidebar.thread-preview",
    ].filter((target) => this.profile.targets[target]);
  }
  /** The app profile selected for this Codex version. */
  get profile() {
    return this.compatibility.app.profile;
  }
  /** Resolver for the current profile and hotfix generation. */
  get locator() {
    const generation = this.compatibility.generation;
    if (this.currentLocator?.generation !== generation) {
      /** @type {(Locator & { generation?: unknown }) | undefined} */
      this.currentLocator = new Locator(this.document, this.profile, {
        heuristics: {
          ...staticHeuristics,
          messageSurfaces: (scope) =>
            discoverMessageSurfaces(
              /** @type {Parameters<typeof discoverMessageSurfaces>[0]} */ (scope),
              this.compatibility.profile,
              // Outside a render pass there is no shared snapshot; measure fresh.
              this.paintDiscovery.snapshot || undefined,
            ),
        },
        overrides: this.compatibility.profile.targets,
        verified: this.compatibility.verified,
      });
      this.currentLocator.generation = generation;
      this.currentLocator.pageWorkspace = this.pageWorkspace;
    }
    return this.currentLocator;
  }
  context() {
    const c = this.profile.context;
    const active = this.document.querySelector(c.activeThread);
    return {
      thread: active?.getAttribute(c.threadId) || null,
      project:
        active?.closest(c.projectList)?.getAttribute(c.projectListId) ||
        this.document.querySelector(c.currentProject)?.getAttribute(c.projectId) ||
        null,
    };
  }
  discover() {
    return this.locator.cachePass(() => this.discoverTargets());
  }
  discoverTargets() {
    const d = this.document;
    const locator = this.locator;
    /** @type {DiscoveredTarget[]} */
    const result = [];
    /**
     * @param {string} target
     * @param {Element | null | undefined} el
     * @param {string | null} [item]
     * @param {Record<string, string | null>} [context]
     */
    const add = (target, el, item = null, context = {}) => {
      if (
        el &&
        !el.closest("[data-coskin-ui]") &&
        !(
          this.compatibility.profile.protect.length &&
          el.closest(this.compatibility.profile.protect.join(","))
        )
      )
        result.push({
          target,
          el,
          item,
          context,
          paintSources: [
            "app.background",
            "main.surface",
            "composer.surface",
            "summary.surface",
          ].includes(target)
            ? (retained) =>
                this.paintDiscovery.plan(el, target, () =>
                  discoverPaintSources(
                    target,
                    el,
                    retained,
                    this.compatibility.profile,
                    // Paint plans run inside a render pass, which owns a snapshot.
                    /** @type {import("./surface-discovery.js").PaintSnapshot} */ (
                      this.paintDiscovery.snapshot
                    ),
                  ),
                )
            : undefined,
        });
    };
    /** @param {string} target */
    const resolve = (target) => {
      const found = locator.resolve(target);
      found.elements.forEach((el, index) =>
        add(target, el, found.items[index], found.contexts[index]),
      );
      return found;
    };
    resolve("app.background");
    resolve("main.surface");
    this.messageViewportActive = !!d.querySelector(
      [
        this.profile.selectors["message.viewport"],
        ...this.compatibility.profile.messageAnchors,
      ].join(","),
    );
    resolve("message.surface");
    resolve("sidebar.surface");
    // Navigation matches a narrow vertical container with original icon-only buttons.
    this.navigation = resolve("navigation.bar").elements[0] || null;
    for (const [, target] of navigationDestinations)
      if (this.profile.targets[target]) resolve(target);
    for (const target of namedTargets) resolve(target);
    resolve("sidebar.thread-row");
    resolve("sidebar.project-row");
    resolve("composer.surface");
    resolve("summary.surface");
    const cards = locator.resolve("sidebar.thread-preview").elements;
    if (cards.length === 1 && this.hoveredThread?.el.isConnected) {
      const row = this.hoveredThread.el.getBoundingClientRect(),
        card = cards[0].getBoundingClientRect();
      if (
        card.left >= row.right - 16 &&
        card.top < row.bottom &&
        card.bottom > row.top
      )
        add(
          "sidebar.thread-preview",
          cards[0],
          this.hoveredThread.item,
          this.hoveredThread.context,
        );
    }
    // Codex keeps a closed 0x0 hover card (role="dialog") mounted per sidebar
    // thread; only dialogs that are actually open are worth painting.
    resolve("dialog.surface");
    this.trackHealth();
    return result;
  }
  // Keep a short history of changes in which core targets resolve, so a
  // report shows when a hook disappeared, not only that it is missing now.
  trackHealth() {
    const { summary } = this.locator.health();
    /** @param {string[]} names */
    const targets = (names) =>
      names.filter((name) => this.profile.targets[name]);
    const entry = {
      pageOpen: this.pageOpen,
      missing: targets(summary.missing),
      ambiguous: targets(summary.ambiguous),
      fallback: targets(summary.fallback),
    };
    const signature = JSON.stringify(entry);
    if (signature === this.healthSignature) return;
    /** @type {string | undefined} */
    this.healthSignature = signature;
    this.healthRevision++;
    const now = Date.now();
    const last = this.healthHistory.at(-1);
    // Coalesce bursts (page mount, route change) into one entry per second.
    if (last && now - last.at < 1000) this.healthHistory.pop();
    this.healthHistory.push({ at: now, ...entry });
    if (this.healthHistory.length > 16) this.healthHistory.shift();
  }
  /**
   * Per-target and per-anchor resolution report for the selected profile:
   * status found/missing/ambiguous/unresolved and the matched strategy.
   */
  locatorHealth() {
    const locator = this.locator;
    for (const name of Object.keys(this.profile.anchors)) locator.resolve(name);
    const policy = this.compatibility.diagnostics();
    return {
      appId: this.profile.appId,
      appVersion: this.version,
      profile: policy.profile,
      profileChain: policy.profileChain,
      profileReason: policy.profileReason,
      hotfix: policy.applicable ? policy.hotfix : null,
      revision: this.healthRevision,
      losses: Object.fromEntries(locator.missingCore),
      pageOpen: this.pageOpen,
      history: this.healthHistory.map((entry) => ({ ...entry })),
      ...locator.health(),
    };
  }
  /** @param {EventTarget | null} node */
  pointer(node) {
    const row =
      node instanceof Element
        ? this.locator.closest(node, "sidebar.thread-row")
        : null;
    if (row) {
      // The hotfix may replace the id and context rules (see locator.spec).
      const spec = /** @type {import("./locator.js").TargetSpec} */ (
        this.locator.spec("sidebar.thread-row")
      );
      const item = itemOf(row, /** @type {import("./locator.js").ItemSpec[]} */ (spec.item));
      const project = /** @type {{ closest: string, attribute: string } | undefined} */ (
        spec.context?.project
      );
      this.hoveredThread = {
        el: row,
        item,
        context: {
          thread: item,
          project: project
            ? row.closest(project.closest)?.getAttribute(project.attribute) || null
            : null,
        },
      };
    } else if (
      !(
        node instanceof Element &&
        node.closest(this.profile.selectors["thread.preview"])
      )
    )
      this.hoveredThread = null;
  }
  /** @param {Element} el */
  state(el) {
    const state = this.profile.state;
    /** @param {readonly (readonly string[])[]} pairs */
    const marked = (pairs) =>
      pairs.some(([attribute, value]) => el.getAttribute(attribute) === value);
    return {
      selected: marked(state.selected),
      hover: el.matches(":hover"),
      focusVisible: el.matches(":focus-visible"),
      pressed: el.matches(":active"),
      disabled: el.matches(":disabled") || marked(state.disabled),
    };
  }
  disposeEntry() {
    this.entryWrapper?.remove();
    this.entryWrapper = null;
  }
  /** @param {HTMLElement} button */
  entry(button) {
    this.discover();
    const home = this.navigation?.querySelector(
      this.profile.selectors["navigation.home"],
    );
    if (home?.parentElement) {
      this.entryWrapper?.remove();
      const wrapper = /** @type {HTMLElement} */ (
        home.parentElement.cloneNode(false)
      );
      wrapper.dataset.coskinUi = "";
      wrapper.removeAttribute("id");
      wrapper.append(button);
      home.parentElement.after(wrapper);
      this.entryWrapper = wrapper;
      return true;
    }
    return this.sidebarEntry(button);
  }
  // Codex 26.1209 removed the icon-only navigation rail. Its destinations now
  // live in a React-managed list that recounts its rows (a foreign row pushes
  // native destinations into "More"), so the entry joins the sidebar header's
  // icon buttons instead, after the native search button (or, when its label
  // is unknown, after the last button of the header's icon row).
  /** @param {HTMLElement} button */
  sidebarEntry(button) {
    const search = this.locator.first("sidebar.entry-anchor", { ignore: button });
    if (!search?.parentElement) return false;
    this.entryWrapper?.remove();
    this.entryWrapper = null;
    button.className = search.className;
    const size = search.getBoundingClientRect();
    if (size.width > 0 && size.height > 0)
      Object.assign(button.style, {
        width: size.width + "px",
        height: size.height + "px",
      });
    search.after(button);
    return true;
  }
  // The page replaces everything beside the navigation column: the old icon
  // rail, or (26.1209+) the whole sidebar column that holds the navigation list.
  /** Top of the app content below the window title bar. */
  contentTop() {
    return contentTopOf(this.document, this.locator);
  }
  /**
   * The one workspace row holding the navigation column, found by its marker
   * or, when the marker changed, structurally (see the workspace.row anchor).
   * @param {Element} rail
   */
  workspaceOf(rail) {
    const workspace = this.locator.first("workspace.row", { record: false });
    return workspace && workspace !== rail && workspace.contains(rail) ? workspace : null;
  }
  pageAnchor() {
    const locator = this.locator;
    let rail = locator.first("navigation.rail");
    let workspace = rail && this.workspaceOf(rail);
    if (rail && workspace) return { rail, workspace };
    rail = locator.first("sidebar.nav", { record: false });
    workspace = rail && this.workspaceOf(rail);
    if (!rail || !workspace) return null;
    const width = rail.getBoundingClientRect().width;
    while (
      rail.parentElement &&
      rail.parentElement !== workspace &&
      rail.parentElement.getBoundingClientRect().width <= width + 2
    )
      rail = rail.parentElement;
    return { rail, workspace };
  }
  // The library deliberately covers the chat. Re-evaluate it immediately on
  // both transitions, including when no MutationObserver notification arrives.
  get pageOpen() { return !!this.pageWorkspace; }
  /** @param {Element | null} workspace */
  setPageWorkspace(workspace) {
    this.pageWorkspace = this.locator.pageWorkspace = workspace;
    this.locator.resolve("main.surface");
    this.trackHealth();
  }
  /** @param {HTMLElement} host */
  openPage(host) {
    const anchor = this.pageAnchor();
    if (!anchor) throw Error("현재 화면에서 CoSkin 페이지를 열 수 없습니다.");
    const { rail, workspace } = anchor;
    const focus = this.document.activeElement;
    /** @type {Map<HTMLElement, { hidden: boolean, inert: boolean, display: string, priority: string, scrollTop: number, scrollLeft: number }>} */
    const saved = new Map();
    /** @param {HTMLElement} element */
    const hideElement = (element) => {
      if (
        element === host ||
        element.hasAttribute("data-coskin-ui") ||
        element.hasAttribute("data-coskin-decoration")
      )
        return;
      if (!saved.has(element))
        saved.set(element, {
          hidden: element.hidden,
          inert: element.inert,
          display: element.style.getPropertyValue("display"),
          priority: element.style.getPropertyPriority("display"),
          scrollTop: element.scrollTop,
          scrollLeft: element.scrollLeft,
        });
      element.hidden = true;
      element.inert = true;
      element.style.setProperty("display", "none", "important");
    };
    const isolate = () => {
      let branch = rail;
      while (branch.parentElement && branch !== workspace) {
        for (const sibling of branch.parentElement.children)
          if (sibling !== branch) hideElement(/** @type {HTMLElement} */ (sibling));
        branch = branch.parentElement;
      }
    };
    const layout = () => {
      const bounds = workspace.getBoundingClientRect();
      const railBounds = rail.getBoundingClientRect();
      host.style.position = "fixed";
      host.style.inset = "auto";
      host.style.left = railBounds.right + "px";
      host.style.top = bounds.top + "px";
      host.style.width = Math.max(0, bounds.right - railBounds.right) + "px";
      host.style.height = bounds.height + "px";
      host.style.zIndex = "2147482999";
    };
    this.document.body.append(host);
    isolate();
    layout();
    const observer = new MutationObserver(isolate);
    observer.observe(workspace, { childList: true, subtree: true });
    const resize = new ResizeObserver(layout);
    resize.observe(workspace);
    resize.observe(rail);
    this.setPageWorkspace(workspace);
    queueMicrotask(() => host.shadowRoot?.querySelector("button")?.focus());
    return () => {
      observer.disconnect();
      resize.disconnect();
      for (const [element, state] of saved) {
        element.hidden = state.hidden;
        element.inert = state.inert;
        if (state.display)
          element.style.setProperty("display", state.display, state.priority);
        else element.style.removeProperty("display");
        element.scrollTop = state.scrollTop;
        element.scrollLeft = state.scrollLeft;
      }
      this.setPageWorkspace(null);
      for (const property of [
        "position",
        "inset",
        "left",
        "top",
        "width",
        "height",
        "z-index",
      ])
        host.style.removeProperty(property);
      if (focus?.isConnected)
        /** @type {HTMLElement} */ (focus).focus({ preventScroll: true });
    };
  }
}
