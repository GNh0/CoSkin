// @ts-check
// Resolves a logical target ("main.surface", "composer.surface", ...) or a
// named anchor to DOM elements through the ordered fallback chain of an app
// profile (profiles/<appId>/<version>.json). The profile is data only: steps
// name CSS selectors, attribute lookups and a closed set of code-owned
// heuristics and filters. Every resolution reports the strategy that matched,
// which feeds the health report.

/**
 * One step of a profile fallback chain.
 * @typedef {object} LocatorStep
 * @property {string} strategy
 * @property {string} [selector]
 * @property {string} [from]
 * @property {string} [closest]
 * @property {string} [ancestorContaining]
 * @property {number} [maxDepth]
 * @property {string} [heuristic]
 * @property {string | string[]} [names]
 * @property {string[]} [nameAttributes]
 * @property {string} [classPrefix]
 * @property {string} [tag]
 * @property {string} [onlyWithout]
 * @property {string} [requires]
 * @property {string} [source]
 */
/** @typedef {{ attribute: string, prefix?: string, maxLength?: number }} ItemSpec */
/** @typedef {"item" | { closest: string, attribute: string }} ContextSource */
/**
 * A logical target or anchor declared by an app profile.
 * @typedef {object} TargetSpec
 * @property {string} cardinality "first" | "unique" | "all"
 * @property {string} [expect] "core" | "situational" | "legacy"
 * @property {string[]} [filter]
 * @property {string} [exclude]
 * @property {string} [root]
 * @property {string} [within]
 * @property {Array<LocatorStep | LocatorStep[]>} chain
 * @property {ItemSpec[]} [item]
 * @property {Record<string, ContextSource>} [context]
 */
/**
 * The part of a resolved app profile the locator reads.
 * @typedef {object} LocatorProfile
 * @property {string} [id]
 * @property {Readonly<Record<string, TargetSpec>>} [targets]
 * @property {Readonly<Record<string, TargetSpec>>} [anchors]
 * @property {Readonly<Record<string, string[]>>} [labels]
 * @property {Readonly<Record<string, string>>} [selectors]
 */
/** @typedef {(scope: ParentNode, step: LocatorStep, options: ResolveOptions) => Iterable<Element>} LocatorHeuristic */
/**
 * @typedef {object} LocatorOptions
 * @property {Record<string, LocatorHeuristic>} [heuristics]
 * @property {Record<string, LocatorStep[]>} [extraTiers]
 * @property {() => number} [now]
 */
/**
 * @typedef {object} ResolveOptions
 * @property {boolean} [primaryOnly]
 * @property {Element | null} [ignore]
 * @property {boolean} [record] default true
 */
/**
 * @typedef {object} Resolution
 * @property {string} name
 * @property {string} kind
 * @property {string} expect
 * @property {string} status
 * @property {Element[]} elements
 * @property {(string | null)[]} items
 * @property {Record<string, string | null>[]} contexts
 * @property {Element[]} candidates
 * @property {string | null} strategy
 * @property {string[]} strategies
 * @property {string | null} source
 * @property {number} tier
 * @property {boolean} fallback
 * @property {string} [reason]
 */
/**
 * @typedef {object} ResolutionRecord
 * @property {string} kind
 * @property {string} expect
 * @property {string} status
 * @property {number} count
 * @property {string | null} strategy
 * @property {string[]} strategies
 * @property {string | null} source
 * @property {number} tier
 * @property {boolean} fallback
 * @property {string} [reason]
 * @property {number} [at]
 */

export const STRATEGIES = Object.freeze(["aria", "data", "structure", "class"]);
export const CARDINALITIES = Object.freeze(["first", "unique", "all"]);
export const EXPECTATIONS = Object.freeze(["core", "situational", "legacy"]);
export const HEURISTICS = Object.freeze([
  "featurePageContent",
  "messageSurfaces",
  "headerIconButton",
]);
export const STEP_FIELDS = Object.freeze([
  "strategy",
  "selector",
  "from",
  "closest",
  "ancestorContaining",
  "maxDepth",
  "heuristic",
  "names",
  "nameAttributes",
  "classPrefix",
  "tag",
  "onlyWithout",
  "requires",
]);
export const SPEC_FIELDS = Object.freeze([
  "cardinality",
  "expect",
  "filter",
  "exclude",
  "root",
  "within",
  "chain",
  "item",
  "context",
]);

/**
 * Rendered dialogs count as open; Codex keeps closed hover cards mounted at 0x0.
 * @param {Element} el
 */
export function dialogOpen(el) {
  if (typeof el.checkVisibility === "function") return el.checkVisibility();
  return el.getClientRects().length > 0;
}

// When the search label is renamed or translated into a locale CoSkin does not
// know, the entry still needs a stable place: the header's row of icon-only
// buttons above the navigation list. The last button of the first such row is used.
/**
 * @param {ParentNode | null | undefined} sidebar
 * @param {Element[]} buttons
 * @param {string | undefined} listSelector
 * @returns {Element | null | undefined}
 */
export function headerIconButton(sidebar, buttons, listSelector) {
  const list = sidebar?.querySelector(/** @type {string} */ (listSelector));
  if (!list) return null;
  /** @param {Element} candidate */
  const iconOnly = (candidate) =>
    !list.contains(candidate) &&
    candidate.querySelector("svg") &&
    !(/** @type {string} */ (candidate.textContent).trim()) &&
    // Preceding the navigation list in document order: the header, not a row.
    (list.compareDocumentPosition(candidate) & 2) !== 0;
  const icons = buttons.filter(iconOnly);
  for (const candidate of icons) {
    const row = icons.filter(
      (other) => other.parentElement === candidate.parentElement,
    );
    if (row.length >= 2) return row.at(-1);
  }
  return null;
}

/** @type {Readonly<Record<string, (el: Element) => boolean>>} */
export const FILTERS = Object.freeze({
  /** @param {Element} el */
  visible(el) {
    const bounds = el.getBoundingClientRect();
    return bounds.width > 0 && bounds.height > 0;
  },
  // The legacy navigation rail: a narrow vertical container of icon buttons.
  /** @param {Element} el */
  railGeometry(el) {
    const r = el.getBoundingClientRect();
    return (
      r.width > 0 &&
      r.width < 100 &&
      r.height > 150 &&
      el.querySelectorAll("button").length >= 2
    );
  },
  /** @param {Element} el */
  iconControl(el) {
    return !!el.querySelector("svg") && el.getBoundingClientRect().width > 0;
  },
  open: dialogOpen,
});

/**
 * First usable id from an item spec ([{attribute, prefix?, maxLength?}]).
 * @param {Element} el
 * @param {readonly ItemSpec[]} spec
 */
export function itemOf(el, spec) {
  for (const { attribute, prefix = "", maxLength } of spec) {
    const value = el.getAttribute(attribute);
    if (!value) continue;
    return maxLength !== undefined && value.length > maxLength
      ? null
      : prefix + value;
  }
  return null;
}

/**
 * @param {Element} el
 * @param {Readonly<Record<string, ContextSource>>} spec
 * @param {string | null} item
 */
function contextOf(el, spec, item) {
  /** @type {Record<string, string | null>} */
  const context = {};
  for (const [key, source] of Object.entries(spec))
    context[key] =
      source === "item"
        ? item
        : el.closest(source.closest)?.getAttribute(source.attribute) || null;
  return context;
}

/**
 * @param {Element} el
 * @param {string} selector
 */
function ancestorContaining(el, selector, maxDepth = 4) {
  let node = el.parentElement;
  for (let depth = 0; node && depth < maxDepth; depth++) {
    if (node.querySelector(selector)) return node;
    node = node.parentElement;
  }
  return null;
}

/** @param {LocatorStep} step */
function classSelector(step) {
  return (step.tag || "") + '[class*="' + step.classPrefix + '"]';
}

/**
 * @param {Element} el
 * @param {string} prefix
 */
function hasClassPrefix(el, prefix) {
  return (el.getAttribute("class") || "")
    .split(/\s+/)
    .some((token) => token.startsWith(prefix));
}

/**
 * The CSS selector a step matches with, if it has one (for closest() and observation).
 * @param {LocatorStep} step
 * @returns {string | null}
 */
export function stepSelector(step) {
  if (step.classPrefix) return classSelector(step);
  return step.heuristic ? null : step.from ? null : step.selector || null;
}

/**
 * @param {ParentNode} root
 * @param {string} selector
 * @returns {Element[]}
 */
const all = (root, selector) => [...(root.querySelectorAll?.(selector) || [])];

export class Locator {
  /**
   * @param {ParentNode} document the page document (or any querySelector root)
   * @param {LocatorProfile} profile resolved app profile ({ id, targets, anchors, labels, selectors })
   * @param {LocatorOptions} [options]
   */
  constructor(document, profile, options = {}) {
    this.document = document;
    this.profile = profile;
    this.heuristics = options.heuristics || {};
    this.extraTiers = options.extraTiers || {};
    this.now = options.now || (() => Date.now());
    /** @type {Map<string, ResolutionRecord>} */
    this.records = new Map();
    /** @type {Map<string, Element[]> | null} */
    this.queryCache = null;
  }
  /**
   * @param {string} name
   * @returns {TargetSpec | null}
   */
  spec(name) {
    return this.profile.targets?.[name] || this.profile.anchors?.[name] || null;
  }
  /** @param {string} name */
  kind(name) {
    return this.profile.targets?.[name] ? "target" : "anchor";
  }
  /** Tiers in priority order: the profile's first tier, a hotfix tier, then profile fallbacks. */
  /**
   * @param {string} name
   * @returns {LocatorStep[][]}
   */
  tiers(name) {
    const spec = /** @type {TargetSpec} */ (this.spec(name));
    const tiers = spec.chain.map((entry) =>
      Array.isArray(entry) ? entry : [entry],
    );
    const extra = this.extraTiers[name];
    if (extra?.length) tiers.splice(1, 0, extra);
    return tiers;
  }
  /** Share document-wide query results within one discovery pass (named controls all scan buttons). */
  /**
   * @template T
   * @param {() => T} run
   * @returns {T}
   */
  cachePass(run) {
    this.queryCache = new Map();
    try {
      return run();
    } finally {
      this.queryCache = null;
    }
  }
  /**
   * @param {ParentNode} scope
   * @param {string} selector
   */
  query(scope, selector) {
    if (!this.queryCache || scope !== this.document) return all(scope, selector);
    let found = this.queryCache.get(selector);
    if (!found) this.queryCache.set(selector, (found = all(scope, selector)));
    return found;
  }
  /**
   * @param {string | string[]} value
   * @returns {readonly string[]}
   */
  names(value) {
    return Array.isArray(value) ? value : this.profile.labels?.[value] || [];
  }
  /** @param {string} selector */
  present(selector) {
    return typeof this.document.querySelector === "function"
      ? !!this.document.querySelector(selector)
      : all(this.document, selector).length > 0;
  }
  /**
   * @param {LocatorStep} step
   * @param {ParentNode} scope
   * @param {TargetSpec} spec
   * @param {ResolveOptions} options
   * @returns {Element[] | null}
   */
  candidates(step, scope, spec, options) {
    if (step.onlyWithout && this.present(step.onlyWithout)) return null;
    /** @type {Element[]} */
    let found;
    if (step.heuristic) {
      const heuristic = this.heuristics[step.heuristic];
      if (step.heuristic === "headerIconButton") {
        const buttons = this.query(scope, step.selector || "button").filter(
          (button) => this.allowed(button, spec, options),
        );
        const button = headerIconButton(
          scope,
          buttons,
          this.profile.selectors?.["sidebar.nav-list"],
        );
        found = button ? [button] : [];
      } else found = heuristic ? [...heuristic(scope, step, options)] : [];
    } else if (step.from) {
      found = [];
      for (const el of this.query(scope, step.from)) {
        const mapped = step.closest
          ? el.closest(step.closest)
          : step.ancestorContaining
            ? ancestorContaining(el, step.ancestorContaining, step.maxDepth)
            : el;
        if (mapped) found.push(mapped);
      }
    } else if (step.classPrefix)
      found = this.query(scope, classSelector(step)).filter((el) =>
        hasClassPrefix(el, /** @type {string} */ (step.classPrefix)),
      );
    else if (
      spec.cardinality === "first" &&
      !step.names &&
      !step.requires &&
      !spec.filter?.length &&
      !spec.exclude &&
      !options.ignore &&
      typeof scope.querySelector === "function"
    ) {
      const el = scope.querySelector(/** @type {string} */ (step.selector));
      found = el ? [el] : [];
    } else found = this.query(scope, /** @type {string} */ (step.selector));
    if (step.names) {
      const names = this.names(step.names);
      const attributes = step.nameAttributes || ["aria-label", "title"];
      found = found.filter((el) =>
        attributes.some((attribute) =>
          names.includes(/** @type {string} */ (el.getAttribute(attribute))),
        ),
      );
    }
    const requires = step.requires;
    if (requires)
      found = found.filter((el) => el.querySelector(requires));
    return found;
  }
  /**
   * @param {Element} el
   * @param {TargetSpec} spec
   * @param {ResolveOptions} options
   */
  allowed(el, spec, options) {
    if (options.ignore && options.ignore === el) return false;
    if (spec.exclude && el.closest?.(spec.exclude)) return false;
    for (const name of spec.filter || []) if (!FILTERS[name](el)) return false;
    return true;
  }
  /**
   * Resolve a target or anchor.
   * @param {string} name
   * @param {ResolveOptions} [options] { primaryOnly, ignore (element), record (default true) }
   * @returns {Resolution}
   */
  resolve(name, options = {}) {
    const spec = this.spec(name);
    /** @type {Resolution} */
    const result = {
      name,
      kind: spec ? this.kind(name) : "unknown",
      expect: spec?.expect || "situational",
      status: "missing",
      elements: [],
      items: [],
      contexts: [],
      candidates: [],
      strategy: null,
      strategies: [],
      source: null,
      tier: -1,
      fallback: false,
    };
    if (!spec) {
      result.status = "unsupported";
      return result;
    }
    let scope = this.document;
    if (spec.within) {
      const within = this.resolve(spec.within, options).elements[0];
      if (!within) {
        result.reason = "scope";
        return this.record(result, options);
      }
      scope = within;
    }
    const tiers = this.tiers(name);
    for (let tier = 0; tier < tiers.length; tier++) {
      if (options.primaryOnly && tier > 0) break;
      /** @type {Map<Element, { step: LocatorStep, item: string | null }>} */
      const found = new Map();
      for (const step of tiers[tier]) {
        const candidates = this.candidates(step, scope, spec, options);
        if (!candidates) continue;
        for (let el of candidates) {
          if (!this.allowed(el, spec, options)) continue;
          if (spec.root) el = el.closest(spec.root) || el;
          if (spec.item) {
            const item = itemOf(el, spec.item);
            if (!item) continue;
            if (!found.has(el)) found.set(el, { step, item });
          } else if (!found.has(el)) found.set(el, { step, item: null });
        }
      }
      if (!found.size) continue;
      const entries = [...found];
      result.candidates = entries.map(([el]) => el);
      result.tier = tier;
      result.fallback = tier > 0;
      result.strategies = [
        ...new Set(entries.map(([, { step }]) => step.strategy)),
      ];
      result.strategy = entries[0][1].step.strategy;
      result.source = entries[0][1].step.source || "profile";
      const chosen =
        spec.cardinality === "all"
          ? entries
          : spec.cardinality === "first" || entries.length === 1
            ? entries.slice(0, 1)
            : [];
      if (!chosen.length) {
        result.status = "ambiguous";
        break;
      }
      result.status = "found";
      result.elements = chosen.map(([el]) => el);
      result.items = chosen.map(([, { item }]) => item);
      result.contexts = chosen.map(([el, { item }]) =>
        spec.context ? contextOf(el, spec.context, item) : /** @type {Record<string, string | null>} */ ({}),
      );
      break;
    }
    return this.record(result, options);
  }
  /**
   * First element of a resolution, or null.
   * @param {string} name
   * @param {ResolveOptions} [options]
   * @returns {Element | null}
   */
  first(name, options = {}) {
    return this.resolve(name, options).elements[0] || null;
  }
  /**
   * Nearest ancestor-or-self matching any selector step of a target or anchor.
   * @param {Element | null | undefined} el
   * @param {string} name
   * @returns {Element | null}
   */
  closest(el, name) {
    const spec = this.spec(name);
    if (!spec || !el?.closest) return null;
    for (const tier of this.tiers(name))
      for (const step of tier) {
        const selector = stepSelector(step);
        if (!selector) continue;
        const match = el.closest(selector);
        if (match && (!step.classPrefix || hasClassPrefix(match, step.classPrefix)))
          return match;
      }
    return null;
  }
  /**
   * @param {Resolution} result
   * @param {ResolveOptions} options
   */
  record(result, options) {
    if (options.record === false || options.primaryOnly) return result;
    this.records.set(result.name, {
      kind: result.kind,
      expect: result.expect,
      status: result.status,
      count:
        result.status === "ambiguous"
          ? result.candidates.length
          : result.elements.length,
      strategy: result.strategy,
      strategies: result.strategies,
      source: result.source,
      tier: result.tier,
      fallback: result.fallback,
      reason: result.reason,
      at: this.now(),
    });
    return result;
  }
  /** Names the profile declares, targets first. */
  declared() {
    return [
      ...Object.keys(this.profile.targets || {}),
      ...Object.keys(this.profile.anchors || {}),
    ];
  }
  /**
   * Per-target found/missing/ambiguous with the matched strategy. Names never
   * resolved since the locator was created are reported as "unresolved".
   */
  health() {
    /** @type {Record<string, Omit<ResolutionRecord, "kind">>} */
    const targets = {};
    /** @type {Record<string, Omit<ResolutionRecord, "kind">>} */
    const anchors = {};
    /** @type {{ core: number, coreFound: number, missing: string[], ambiguous: string[], fallback: string[], legacyPresent: string[], unresolved: string[] }} */
    const summary = {
      core: 0,
      coreFound: 0,
      missing: [],
      ambiguous: [],
      fallback: [],
      legacyPresent: [],
      unresolved: [],
    };
    for (const name of this.declared()) {
      const spec = /** @type {TargetSpec} */ (this.spec(name));
      /** @type {ResolutionRecord} */
      const record = this.records.get(name) || {
        kind: this.kind(name),
        expect: spec.expect || "situational",
        status: "unresolved",
        count: 0,
        strategy: null,
        strategies: [],
        source: null,
        tier: -1,
        fallback: false,
      };
      const { kind, ...entry } = record;
      (kind === "anchor" ? anchors : targets)[name] = entry;
      if (entry.status === "unresolved") summary.unresolved.push(name);
      if (entry.expect === "core") {
        summary.core++;
        if (entry.status === "found") summary.coreFound++;
        else summary.missing.push(name);
      }
      if (entry.status === "ambiguous") summary.ambiguous.push(name);
      if (entry.status === "found" && entry.fallback) summary.fallback.push(name);
      if (entry.expect === "legacy" && entry.status === "found")
        summary.legacyPresent.push(name);
    }
    return { summary, targets, anchors };
  }
}
