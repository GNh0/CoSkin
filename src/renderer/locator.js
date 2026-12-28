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
 * @property {string} [id] stable name a signed hotfix can disable or reorder
 * @property {string} [selector]
 * @property {string} [from]
 * @property {string} [closest]
 * @property {string} [ancestorContaining]
 * @property {number} [maxDepth]
 * @property {string} [heuristic]
 * @property {string[]} [of] commonAncestor: the names whose elements it joins
 * @property {string} [below] commonAncestor: the result must lie strictly inside this name's element
 * @property {string | string[]} [names]
 * @property {string[]} [nameAttributes]
 * @property {string} [classPrefix]
 * @property {string} [tag]
 * @property {string} [onlyWithout] skip a candidate that carries, holds or sits inside these markers
 * @property {string} [requires]
 * @property {string} [confidence] "high" (default) | "low": low steps stay off on unverified app versions
 * @property {string} [source]
 */
/** @typedef {{ attribute: string, prefix?: string, maxLength?: number }} ItemSpec */
/** @typedef {"item" | { closest: string, attribute: string }} ContextSource */
/**
 * A logical target or anchor declared by an app profile.
 * @typedef {object} TargetSpec
 * @property {string} cardinality "first" | "unique" | "all"
 * @property {string} [expect] "core" | "situational" | "legacy"
 * @property {string} [unverified] "confident" (default: high-confidence steps only) | "off", on app versions no profile verified
 * @property {string[]} [filter]
 * @property {string} [exclude]
 * @property {string} [root]
 * @property {string} [within]
 * @property {Array<LocatorStep | LocatorStep[]>} chain
 * @property {ItemSpec[]} [item]
 * @property {Record<string, ContextSource>} [context]
 */
/**
 * A signed hotfix's bounded change to one target or anchor (compiled by
 * app-compatibility.js from markers; never selector text from the hotfix).
 * @typedef {object} TargetOverride
 * @property {LocatorStep[]} [steps] hotfix candidates, one tier
 * @property {string} [position] "first" | "afterPrimary" (default) | "last" | "only"
 * @property {string[]} [disable] profile step ids that no longer run
 * @property {string[]} [order] profile step ids: their tiers first, in this order
 * @property {string} [cardinality]
 * @property {string | null} [within]
 * @property {string} [exclude] extra exclusion, joined with the profile's
 * @property {ItemSpec[]} [item]
 * @property {Record<string, ContextSource>} [context]
 * @property {boolean} [verified] the hotfix verified this target for its app versions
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
 * @property {Readonly<Record<string, TargetOverride>>} [overrides] signed hotfix changes per name
 * @property {boolean} [verified] false on app versions no bundled profile verified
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
export const CONFIDENCES = Object.freeze(["high", "low"]);
export const UNVERIFIED_MODES = Object.freeze(["confident", "off"]);
export const HEURISTICS = Object.freeze([
  "featurePageContent",
  "messageSurfaces",
  "headerIconButton",
  "commonAncestor",
]);
export const STEP_FIELDS = Object.freeze([
  "strategy",
  "id",
  "selector",
  "from",
  "closest",
  "ancestorContaining",
  "maxDepth",
  "heuristic",
  "of",
  "below",
  "names",
  "nameAttributes",
  "classPrefix",
  "tag",
  "onlyWithout",
  "requires",
  "confidence",
]);
export const SPEC_FIELDS = Object.freeze([
  "cardinality",
  "expect",
  "unverified",
  "filter",
  "exclude",
  "root",
  "within",
  "chain",
  "item",
  "context",
]);
export const STEP_ID = /^[a-z][a-z0-9-]{0,31}$/;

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
 * Attribute names a selector reads ([attr], #id, .class).
 * @param {string | null | undefined} selector
 * @returns {string[]}
 */
export function selectorAttributes(selector) {
  if (!selector) return [];
  const names = [...selector.matchAll(/\[\s*([a-zA-Z][\w-]*)/g)].map((match) => match[1].toLowerCase());
  // Ignore #/. inside quoted attribute values.
  const bare = selector.replace(/"[^"]*"|'[^']*'/g, "");
  if (/#[\w-]/.test(bare)) names.push("id");
  if (/\.[a-zA-Z_-]/.test(bare)) names.push("class");
  return names;
}
/**
 * Every attribute a target's matching reads: selectors, guards, name
 * attributes, class prefixes, item ids and context lookups.
 * @param {Partial<TargetSpec>} spec
 * @returns {Set<string>}
 */
export function specAttributes(spec) {
  const names = new Set();
  /** @param {string | null | undefined} selector */
  const add = (selector) => {
    for (const name of selectorAttributes(selector)) names.add(name);
  };
  add(spec.exclude);
  add(spec.root);
  for (const entry of spec.chain || [])
    for (const step of Array.isArray(entry) ? entry : [entry]) {
      for (const selector of [step.selector, step.from, step.closest, step.ancestorContaining, step.onlyWithout, step.requires])
        add(selector);
      if (step.classPrefix) names.add("class");
      if (step.names) for (const name of step.nameAttributes || ["aria-label", "title"]) names.add(name);
    }
  for (const { attribute } of spec.item || []) names.add(attribute);
  for (const source of Object.values(spec.context || {}))
    if (source !== "item") {
      add(source.closest);
      names.add(source.attribute);
    }
  return names;
}

/**
 * A fallback guard holds for a candidate when the marker is on it, inside it
 * or above it: another part of the page keeping an old marker does not block it.
 * @param {Element} el
 * @param {string} selector
 */
function carries(el, selector) {
  return (
    !!el.matches?.(selector) ||
    !!el.querySelector?.(selector) ||
    !!el.parentElement?.closest(selector)
  );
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
    this.overrides = options.overrides || {};
    this.verified = options.verified !== false;
    this.now = options.now || (() => Date.now());
    /** @type {Map<string, ResolutionRecord>} */
    this.records = new Map();
    /** @type {Map<string, number>} Start a new episode only for the target that disappeared. */
    this.missingCore = new Map();
    this.lossRevision = 0;
    /** @type {Element | null} */
    this.pageWorkspace = null;
    /** @type {Set<Element>} */
    this.inactiveMains = new Set();
    /** @type {Map<string, Element[]> | null} */
    this.queryCache = null;
    /** @type {Map<string, TargetSpec | null>} */
    this.specs = new Map();
    /** @type {Map<string, LocatorStep[][]>} */
    this.tierCache = new Map();
    /** Names being resolved (commonAncestor and within resolve other names). */
    /** @type {Set<string>} */
    this.resolving = new Set();
  }
  /**
   * The profile entry with a hotfix's bounded changes (count, scope, exclusion,
   * item and context rules) applied.
   * @param {string} name
   * @returns {TargetSpec | null}
   */
  spec(name) {
    let spec = this.specs.get(name);
    if (spec !== undefined) return spec;
    const base = this.profile.targets?.[name] || this.profile.anchors?.[name] || null;
    const override = base && this.overrides[name];
    spec = base;
    if (base && override) {
      /** @type {TargetSpec} */
      const merged = { ...base };
      if (override.cardinality) merged.cardinality = override.cardinality;
      if (override.within === null) delete merged.within;
      else if (override.within && this.profile.anchors?.[override.within] && override.within !== name)
        merged.within = override.within;
      if (override.exclude)
        merged.exclude = base.exclude ? base.exclude + "," + override.exclude : override.exclude;
      if (override.item) merged.item = override.item;
      if (override.context) merged.context = override.context;
      spec = merged;
    }
    this.specs.set(name, spec);
    return spec;
  }
  /** @param {string} name */
  kind(name) {
    return this.profile.targets?.[name] ? "target" : "anchor";
  }
  /**
   * Off on an app version no profile verified (unless a hotfix verified it).
   * @param {string} name
   */
  disabled(name) {
    return (
      !this.verified &&
      this.spec(name)?.unverified === "off" &&
      !this.overrides[name]?.verified
    );
  }
  /**
   * Tiers in priority order: the profile's chain (minus disabled steps, minus
   * low-confidence steps on unverified versions, reordered by the hotfix) with
   * the hotfix tier right after the first tier unless it asks for another place.
   * @param {string} name
   * @returns {LocatorStep[][]}
   */
  tiers(name) {
    const cached = this.tierCache.get(name);
    if (cached) return cached;
    const spec = /** @type {TargetSpec} */ (this.spec(name));
    const override = this.overrides[name] || {};
    const trusted = this.verified || !!override.verified;
    const disabled = new Set(override.disable || []);
    /** @type {LocatorStep[][]} */
    let tiers = [];
    for (const entry of spec.chain) {
      const steps = (Array.isArray(entry) ? entry : [entry]).filter(
        (step) =>
          !(step.id && disabled.has(step.id)) &&
          (trusted || step.confidence !== "low"),
      );
      if (steps.length) tiers.push(steps);
    }
    if (override.order?.length) {
      /** @param {LocatorStep[]} tier */
      const rank = (tier) => {
        const ranks = tier
          .map((step) => (step.id ? /** @type {string[]} */ (override.order).indexOf(step.id) : -1))
          .filter((index) => index >= 0);
        return ranks.length ? Math.min(...ranks) : Infinity;
      };
      tiers = tiers
        .map((tier, index) => ({ tier, index, rank: rank(tier) }))
        .sort((a, b) => a.rank - b.rank || a.index - b.index)
        .map(({ tier }) => tier);
    }
    const extra = override.steps || [];
    if (override.position === "only") tiers = extra.length ? [extra] : [];
    else if (extra.length) {
      const at =
        override.position === "first"
          ? 0
          : override.position === "last"
            ? tiers.length
            : Math.min(1, tiers.length);
      tiers.splice(at, 0, extra);
    }
    this.tierCache.set(name, tiers);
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
  /**
   * The nearest element holding every element of the named targets/anchors in
   * separate branches; nothing unless each name resolves unambiguously.
   * @param {LocatorStep} step
   * @param {ResolveOptions} options
   * @returns {Element[]}
   */
  commonAncestor(step, options) {
    /** @type {Element[]} */
    const elements = [];
    for (const name of step.of || []) {
      if (this.resolving.has(name)) return [];
      // Without a workspace marker, hiding the chat removes half the
      // evidence used to identify its row. Keep the mounted row only while
      // it still contains the independently resolved navigation.
      const row = this.pageWorkspace;
      if (name === "main.surface" && row?.isConnected && elements.length && elements.every(el => row.contains(el)))
        return [row];
      const found = this.resolve(name, { ignore: options.ignore, record: false });
      if (found.status !== "found" || !found.elements.length) return [];
      elements.push(...found.elements);
    }
    if (elements.length < 2) return [];
    let ancestor = elements[0].parentElement;
    while (ancestor && !elements.every((el) => ancestor?.contains(el)))
      ancestor = ancestor.parentElement;
    const document = /** @type {Document} */ (/** @type {unknown} */ (this.document));
    if (
      !ancestor ||
      elements.includes(ancestor) ||
      ancestor === document.body ||
      ancestor === document.documentElement
    )
      return [];
    if (step.below) {
      if (this.resolving.has(step.below)) return [];
      const outer = this.resolve(step.below, { record: false }).elements[0];
      if (!outer || outer === ancestor || !outer.contains(ancestor)) return [];
    }
    return [ancestor];
  }
  /**
   * @param {LocatorStep} step
   * @param {ParentNode} scope
   * @param {TargetSpec} spec
   * @param {ResolveOptions} options
   * @returns {Element[] | null}
   */
  candidates(step, scope, spec, options) {
    /** @type {Element[]} */
    let found;
    if (step.heuristic) {
      const heuristic = this.heuristics[step.heuristic];
      if (step.heuristic === "commonAncestor") {
        found = this.commonAncestor(step, options).filter(
          (el) => scope === this.document || (/** @type {Node} */ (/** @type {unknown} */ (scope))).contains?.(el),
        );
      } else if (step.heuristic === "headerIconButton") {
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
    const onlyWithout = step.onlyWithout;
    if (onlyWithout) found = found.filter((el) => !carries(el, onlyWithout));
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
    for (const name of spec.filter || []) if (!FILTERS[name](el)) {
      if (name === "visible" && options.record !== false && !options.primaryOnly && spec === this.spec("main.surface"))
        this.inactiveMains.add(el);
      return false;
    }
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
    if (name === "main.surface" && options.record !== false && !options.primaryOnly) this.inactiveMains.clear();
    if (this.pageWorkspace && name === "main.surface") {
      result.status = "covered";
      return this.record(result, options);
    }
    if (this.disabled(name)) {
      result.status = "disabled";
      result.reason = "unverified";
      return this.record(result, options);
    }
    if (this.resolving.has(name)) {
      result.reason = "cycle";
      return result;
    }
    this.resolving.add(name);
    try {
      return this.record(this.search(name, spec, result, options), options);
    } finally {
      this.resolving.delete(name);
    }
  }
  /**
   * @param {string} name
   * @param {TargetSpec} spec
   * @param {Resolution} result
   * @param {ResolveOptions} options
   * @returns {Resolution}
   */
  search(name, spec, result, options) {
    let scope = this.document;
    if (spec.within) {
      const within = this.resolve(spec.within, options).elements[0];
      if (!within) {
        result.reason = "scope";
        return result;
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
    return result;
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
    if (!spec || !el?.closest || this.disabled(name)) return null;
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
    if (result.expect === "core") {
      if (result.status === "missing" || result.status === "ambiguous") {
        if (!this.missingCore.has(result.name)) this.missingCore.set(result.name, ++this.lossRevision);
      } else this.missingCore.delete(result.name);
    }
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
    /** @type {{ core: number, coreFound: number, missing: string[], ambiguous: string[], fallback: string[], legacyPresent: string[], unresolved: string[], disabled: string[], verified: boolean }} */
    const summary = {
      core: 0,
      coreFound: 0,
      missing: [],
      ambiguous: [],
      fallback: [],
      legacyPresent: [],
      unresolved: [],
      // Off because no profile verified this app version (see "unverified").
      disabled: [],
      verified: this.verified,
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
      if (entry.status === "disabled") summary.disabled.push(name);
      if (entry.expect === "core" && entry.status !== "covered") {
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
