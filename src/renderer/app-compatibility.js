// @ts-check
import { latestAppProfile, profileVerified, selectAppProfile } from "./app-profiles.js";
import { APP_TARGETS } from "../../dist/generated/app-targets.g.js";
import { CARDINALITIES, selectorAttributes, specAttributes } from "./locator.js";
import { documentGeneration } from "./document-generation.js";
const FORMAT = "coskin.app-compatibility";
const APP = "openai.codex.desktop";
/** @typedef {import("./locator.js").LocatorStep} LocatorStep */
/** @typedef {import("./locator.js").TargetOverride} TargetOverride */
/**
 * A validated compatibility hotfix document (dynamic JSON, see validateCompatibilityHotfix).
 * @typedef {Record<string, any>} CompatibilityHotfix
 */
/**
 * One immutable compatibility policy generation: discovery strategy limits,
 * hotfix markers (as selectors) and the app profile's paint vocabulary.
 * @typedef {object} CompatibilityProfile
 * @property {Readonly<{ enabled: boolean, minCoverage: number, maxDepth: number, maxNodes: number }>} shell
 * @property {Readonly<{ enabled: boolean, minCoverage: number }>} pseudo
 * @property {Readonly<{ enabled: boolean, maxFadePx: number }>} composerMask
 * @property {readonly string[]} anchors
 * @property {readonly string[]} protect
 * @property {readonly string[]} messageAnchors
 * @property {readonly Readonly<{ selector: string, clear: readonly string[] }>[]} surfaceFixes
 * @property {import("./app-profiles.js").ProfilePaint} paint
 * @property {Readonly<Record<string, TargetOverride>>} targets
 * @property {readonly string[]} targetSelectors
 * @property {readonly string[]} [observedAttributes] every attribute the selected profile and hotfix match on
 * @property {string} [nameScope] elements whose aria-label/title a profile step reads
 */
/**
 * @typedef {object} CompatibilityDiagnostics
 * @property {string} appVersion
 * @property {string | null} hotfix
 * @property {boolean} applicable
 * @property {number} generation
 * @property {boolean} disposed
 * @property {string} profile
 * @property {string[]} profileChain
 * @property {string} profileReason
 * @property {boolean} verified
 * @property {{ id: string, error: string } | null} rejected a stored policy set aside at start
 * @property {string} document
 */
/** @type {CompatibilityProfile} */
export const defaultCompatibility = Object.freeze({
  shell: Object.freeze({
    enabled: true,
    minCoverage: 0.85,
    maxDepth: 20,
    maxNodes: 128,
  }),
  pseudo: Object.freeze({ enabled: true, minCoverage: 0.85 }),
  composerMask: Object.freeze({ enabled: true, maxFadePx: 128 }),
  anchors: Object.freeze([]),
  protect: Object.freeze([]),
  messageAnchors: Object.freeze([]),
  surfaceFixes: Object.freeze([]),
  // Paint selectors of the latest bundled app profile; hotfix target locators.
  paint: latestAppProfile(APP).paint,
  targets: Object.freeze({}),
  targetSelectors: Object.freeze([]),
  observedAttributes: Object.freeze([]),
  nameScope: "",
});

/**
 * @template {object} T
 * @param {T} value
 * @returns {Readonly<T>}
 */
function freezeProfile(value) {
  for (const part of Object.values(value)) Object.freeze(part);
  return Object.freeze(value);
}
/**
 * @param {any} value
 * @param {string[]} allowed
 */
function fields(value, allowed) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("호환 규칙 형식 오류");
  for (const key of Object.keys(value))
    if (!allowed.includes(key)) throw Error("지원하지 않는 호환 규칙: " + key);
}
/**
 * @param {unknown} value
 * @returns {number[]}
 */
function version(value) {
  if (typeof value !== "string" || !/^\d{1,5}(?:\.\d{1,5}){1,3}$/.test(value))
    throw Error("앱 호환 버전 오류");
  const parts = value.split(".").map(Number);
  if (parts.some((n) => n > 65535)) throw Error("앱 호환 버전 범위 오류");
  return [...parts, ...Array(4 - parts.length).fill(0)];
}
/**
 * @param {number[]} a
 * @param {number[]} b
 */
function compare(a, b) {
  for (let i = 0; i < 4; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}
/** @param {any} value */
function locators(value) {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.length > 16)
    throw Error("호환 표식 개수 제한");
  for (const locator of value) {
    fields(locator, ["tag", "attribute", "value", "classToken"]);
    if (
      locator.tag !== undefined &&
      !["div", "main", "section", "aside"].includes(locator.tag)
    )
      throw Error("호환 표식 요소 오류");
    if (locator.classToken !== undefined) {
      if (
        typeof locator.classToken !== "string" ||
        !/^[a-zA-Z_][a-zA-Z0-9_-]{0,95}$/.test(locator.classToken) ||
        locator.attribute !== undefined ||
        locator.value !== undefined
      )
        throw Error("호환 표식 클래스 오류");
      continue;
    }
    if (
      typeof locator.attribute !== "string" ||
      !/^data-[a-z][a-z0-9-]{0,63}$/.test(locator.attribute)
    )
      throw Error("호환 표식 속성 오류");
    if (
      locator.value !== undefined &&
      (typeof locator.value !== "string" ||
        !/^[a-zA-Z0-9_.:-]{1,64}$/.test(locator.value))
    )
      throw Error("호환 표식 값 오류");
  }
}
// Hotfix entries for profile targets and anchors. They name markers only (no
// selector text, no code) and change a target within fixed bounds: extra
// candidates and where they rank, profile steps turned off or reordered, the
// count and scope constraints, and the item/context rules. The names, step ids
// and context keys come from the generated table both host and renderer check.
const targetTags = ["div", "main", "section", "aside", "nav", "button", "header", "form"];
const targetRoles = [
  "main",
  "navigation",
  "complementary",
  "banner",
  "region",
  "dialog",
  "tooltip",
  "group",
  "button",
  "textbox",
  "form",
  "menuitem",
  "list",
  "listitem",
  "tab",
  "tabpanel",
];
const OVERRIDE_FIELDS = [
  "markers",
  "position",
  "disable",
  "order",
  "cardinality",
  "within",
  "exclude",
  "item",
  "context",
  "verified",
  "minAppVersion",
  "maxAppVersion",
];
const POSITIONS = ["first", "afterPrimary", "last", "only"];
const DATA_ATTRIBUTE = /^data-[a-z][a-z0-9-]{0,63}$/;
/** @type {Readonly<Record<string, Readonly<{ anchor: boolean, steps: readonly string[], context: readonly string[] }>>>} */
export const knownTargets = APP_TARGETS[APP].targets;
/**
 * @param {any} locator
 * @param {readonly string[]} kinds allowed marker kinds
 */
function targetMarker(locator, kinds) {
  fields(locator, ["tag", "attribute", "value", "classToken", "classPrefix", "role", "label"]);
  const present = ["attribute", "classToken", "classPrefix", "role", "label"].filter(
    (key) => locator[key] !== undefined,
  );
  if (present.length !== 1 || !kinds.includes(present[0]))
    throw Error("호환 대상 표식 종류 오류");
  if (locator.tag !== undefined && !targetTags.includes(locator.tag))
    throw Error("호환 표식 요소 오류");
  if (locator.value !== undefined && present[0] !== "attribute")
    throw Error("호환 표식 값 오류");
  if (present[0] === "attribute" || present[0] === "classToken")
    locators([{ ...locator, tag: undefined }]);
  else if (present[0] === "classPrefix") {
    if (
      typeof locator.classPrefix !== "string" ||
      !/^[a-zA-Z_][a-zA-Z0-9_-]{0,95}$/.test(locator.classPrefix)
    )
      throw Error("호환 표식 클래스 오류");
  } else if (present[0] === "role") {
    if (!targetRoles.includes(locator.role)) throw Error("호환 표식 역할 오류");
  } else if (
    typeof locator.label !== "string" ||
    !locator.label.trim() ||
    locator.label.length > 64 ||
    /[\u0000-\u001f\u007f-\u009f]/.test(locator.label)
  )
    throw Error("호환 표식 이름 오류");
}
const CANDIDATE_MARKERS = ["attribute", "classToken", "classPrefix", "role", "label"];
// Exclusions and context lookups become selectors: no free-text labels or prefixes.
const SELECTOR_MARKERS = ["attribute", "classToken", "role"];
/**
 * @param {any} list
 * @param {readonly string[]} kinds
 */
function markerList(list, kinds) {
  if (!Array.isArray(list) || !list.length || list.length > 8)
    throw Error("호환 대상 표식 개수 제한");
  for (const locator of list) targetMarker(locator, kinds);
}
/**
 * @param {any} list
 * @param {readonly string[]} steps
 */
function stepIds(list, steps) {
  if (
    !Array.isArray(list) ||
    !list.length ||
    list.length > 16 ||
    new Set(list).size !== list.length ||
    list.some((id) => typeof id !== "string" || !steps.includes(id))
  )
    throw Error("호환 대상 단계 오류");
}
/** @param {any} value */
function targetLocators(value) {
  if (value === undefined) return;
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("호환 대상 형식 오류");
  const names = Object.keys(value);
  if (names.length > 16) throw Error("호환 대상 개수 제한");
  for (const name of names) {
    const known = Object.hasOwn(knownTargets, name) ? knownTargets[name] : null;
    if (!known) throw Error("지원하지 않는 호환 대상: " + name);
    const entry = value[name];
    if (Array.isArray(entry)) {
      markerList(entry, CANDIDATE_MARKERS);
      continue;
    }
    fields(entry, OVERRIDE_FIELDS);
    if (!Object.keys(entry).length) throw Error("호환 대상 변경 없음: " + name);
    if (entry.markers !== undefined) markerList(entry.markers, CANDIDATE_MARKERS);
    if (
      entry.position !== undefined &&
      (!POSITIONS.includes(entry.position) ||
        (entry.position !== "only" && entry.markers === undefined))
    )
      throw Error("호환 대상 순서 오류");
    if (entry.disable !== undefined) stepIds(entry.disable, known.steps);
    if (entry.order !== undefined) stepIds(entry.order, known.steps);
    if (entry.cardinality !== undefined && !CARDINALITIES.includes(entry.cardinality))
      throw Error("호환 대상 개수 조건 오류");
    if (
      entry.within !== undefined &&
      entry.within !== null &&
      (typeof entry.within !== "string" ||
        entry.within === name ||
        !Object.hasOwn(knownTargets, entry.within) ||
        !knownTargets[entry.within].anchor)
    )
      throw Error("호환 대상 범위 오류");
    if (entry.exclude !== undefined) markerList(entry.exclude, SELECTOR_MARKERS);
    if (entry.item !== undefined) {
      if (!Array.isArray(entry.item) || !entry.item.length || entry.item.length > 4)
        throw Error("호환 대상 식별 규칙 오류");
      for (const rule of entry.item) {
        fields(rule, ["attribute", "prefix", "maxLength"]);
        if (
          typeof rule.attribute !== "string" ||
          !DATA_ATTRIBUTE.test(rule.attribute) ||
          (rule.prefix !== undefined &&
            (typeof rule.prefix !== "string" || !/^[a-zA-Z0-9_.:-]{1,32}$/.test(rule.prefix))) ||
          (rule.maxLength !== undefined &&
            (!Number.isInteger(rule.maxLength) || rule.maxLength < 1 || rule.maxLength > 512))
        )
          throw Error("호환 대상 식별 규칙 오류");
      }
    }
    if (entry.context !== undefined) {
      fields(entry.context, [...known.context]);
      const keys = Object.keys(entry.context);
      if (!keys.length) throw Error("호환 대상 문맥 규칙 오류");
      for (const key of keys) {
        const source = entry.context[key];
        if (source === "item") continue;
        fields(source, ["closest", "attribute"]);
        targetMarker(source.closest, SELECTOR_MARKERS);
        if (typeof source.attribute !== "string" || !DATA_ATTRIBUTE.test(source.attribute))
          throw Error("호환 대상 문맥 규칙 오류");
      }
    }
    if (entry.verified !== undefined && typeof entry.verified !== "boolean")
      throw Error("호환 대상 검증 값 오류");
    if (entry.minAppVersion !== undefined || entry.maxAppVersion !== undefined) {
      const min = version(entry.minAppVersion ?? "0.0");
      const max = version(entry.maxAppVersion ?? "65535.65535.65535.65535");
      if (compare(min, max) > 0) throw Error("앱 호환 버전 순서 오류");
    }
  }
}
/**
 * @param {any} locator
 * @returns {LocatorStep}
 */
function targetStep(locator) {
  const tag = locator.tag || "";
  if (locator.classPrefix !== undefined)
    return { strategy: "class", tag: locator.tag, classPrefix: locator.classPrefix, source: "hotfix" };
  if (locator.classToken !== undefined)
    return { strategy: "class", selector: tag + "." + locator.classToken, source: "hotfix" };
  if (locator.role !== undefined)
    return { strategy: "aria", selector: tag + '[role="' + locator.role + '"]', source: "hotfix" };
  if (locator.label !== undefined)
    return { strategy: "aria", selector: tag || "button", names: [locator.label], source: "hotfix" };
  return { strategy: "data", selector: locatorSelector(locator), source: "hotfix" };
}
/**
 * A selector for an attribute, class-token or role marker.
 * @param {any} locator
 */
const markerSelector = (locator) => /** @type {string} */ (targetStep(locator).selector);
/**
 * The bounded locator change one hotfix entry makes on this app version, or
 * null when the entry's own version range leaves this version out.
 * @param {any} entry
 * @param {number[] | null} current
 * @returns {TargetOverride | null}
 */
function compileTarget(entry, current) {
  if (Array.isArray(entry)) return { steps: entry.map(targetStep) };
  if (entry.minAppVersion !== undefined || entry.maxAppVersion !== undefined) {
    if (!current) return null;
    if (entry.minAppVersion !== undefined && compare(current, version(entry.minAppVersion)) < 0) return null;
    if (entry.maxAppVersion !== undefined && compare(current, version(entry.maxAppVersion)) > 0) return null;
  }
  /** @type {TargetOverride} */
  const override = {};
  if (entry.markers) override.steps = entry.markers.map(targetStep);
  if (entry.position) override.position = entry.position;
  if (entry.disable) override.disable = [...entry.disable];
  if (entry.order) override.order = [...entry.order];
  if (entry.cardinality) override.cardinality = entry.cardinality;
  if (entry.within !== undefined) override.within = entry.within;
  if (entry.exclude) override.exclude = entry.exclude.map(markerSelector).join(",");
  if (entry.item)
    override.item = entry.item.map((/** @type {any} */ rule) => ({ ...rule }));
  if (entry.context)
    override.context = Object.fromEntries(
      Object.entries(entry.context).map(([key, source]) => [
        key,
        source === "item"
          ? "item"
          : { closest: markerSelector(source.closest), attribute: source.attribute },
      ]),
    );
  if (entry.verified) override.verified = true;
  return override;
}
/**
 * @template T
 * @param {T} value
 * @returns {T}
 */
function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const part of Object.values(value)) deepFreeze(part);
  }
  return value;
}

/**
 * @param {{ tag?: string, attribute?: string, value?: string, classToken?: string }} locator
 * @returns {string}
 */
export function locatorSelector(locator) {
  if (locator.classToken) return (locator.tag || "") + "." + locator.classToken;
  return (
    (locator.tag || "") +
    "[" +
    locator.attribute +
    (locator.value === undefined ? "" : '="' + locator.value + '"') +
    "]"
  );
}
/**
 * The envelope every stored policy must keep (format, id, app, version range).
 * The details are checked only when the policy applies to this app version.
 * @param {any} value
 */
function hotfixContract(value) {
  fields(value, [
    "format",
    "formatVersion",
    "id",
    "appId",
    "minAppVersion",
    "maxAppVersion",
    "strategies",
    "anchors",
    "protect",
    "messageAnchors",
    "surfaceFixes",
    "targets",
  ]);
  if (
    value.format !== FORMAT ||
    value.formatVersion !== 1 ||
    value.appId !== APP ||
    typeof value.id !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(value.id || "")
  )
    throw Error("앱 호환 핫픽스 계약 오류");
  if (compare(version(value.minAppVersion), version(value.maxAppVersion)) > 0)
    throw Error("앱 호환 버전 순서 오류");
}
/**
 * Full validation of a hotfix document, independent of the running app version.
 * @param {any} value
 * @returns {CompatibilityHotfix | null}
 */
export function validateCompatibilityHotfix(value) {
  if (value === null) return null;
  hotfixContract(value);
  if (value.strategies !== undefined) {
    fields(value.strategies, ["shell", "pseudo", "composerMask"]);
    for (const [name, strategy] of Object.entries(value.strategies)) {
      const numbers =
        name === "shell"
          ? { minCoverage: [0.75, 1], maxDepth: [2, 24], maxNodes: [16, 160] }
          : name === "pseudo"
            ? { minCoverage: [0.75, 1] }
            : { maxFadePx: [32, 192] };
      fields(strategy, ["enabled", ...Object.keys(numbers)]);
      if (
        strategy.enabled !== undefined &&
        typeof strategy.enabled !== "boolean"
      )
        throw Error("호환 전략 활성 값 오류");
      for (const [key, [min, max]] of Object.entries(numbers))
        if (
          strategy[key] !== undefined &&
          (typeof strategy[key] !== "number" ||
            !Number.isFinite(strategy[key]) ||
            strategy[key] < min ||
            strategy[key] > max ||
            (key !== "minCoverage" && !Number.isInteger(strategy[key])))
        )
          throw Error("호환 전략 범위 오류: " + key);
    }
  }
  locators(value.anchors);
  locators(value.protect);
  locators(value.messageAnchors);
  targetLocators(value.targets);
  if (value.surfaceFixes !== undefined) {
    if (!Array.isArray(value.surfaceFixes) || value.surfaceFixes.length > 16)
      throw Error("호환 표면 수정 개수 제한");
    for (const fix of value.surfaceFixes) {
      fields(fix, ["locator", "clear"]);
      locators([fix.locator]);
      if (
        !Array.isArray(fix.clear) ||
        !fix.clear.length ||
        fix.clear.length > 4 ||
        new Set(fix.clear).size !== fix.clear.length ||
        fix.clear.some(
          (/** @type {string} */ key) =>
            !["background", "backgroundImage", "border", "shadow"].includes(
              key,
            ),
        )
      )
        throw Error("지원하지 않는 표면 수정 속성");
    }
  }
  return structuredClone(value);
}

/**
 * Every attribute the selected profile and the compiled hotfix match on (so an
 * attribute-only change re-runs discovery, see mutation-impact.js), and the
 * elements whose aria-label/title a step compares.
 * @param {import("./app-profiles.js").AppProfile} app
 * @param {Readonly<Record<string, TargetOverride>>} overrides
 */
function matchVocabulary(app, overrides) {
  /** @type {Set<string>} */
  const names = new Set(app.paint.observedAttributes || []);
  /** @type {Set<string>} */
  const nameScope = new Set();
  /** @param {Partial<import("./locator.js").TargetSpec>} spec */
  const addSpec = (spec) => {
    for (const name of specAttributes(spec)) names.add(name);
    for (const entry of spec.chain || [])
      for (const step of Array.isArray(entry) ? entry : [entry])
        if (step.names) nameScope.add(step.selector || "button");
  };
  for (const spec of [...Object.values(app.targets), ...Object.values(app.anchors)]) addSpec(spec);
  for (const override of Object.values(overrides))
    addSpec({
      chain: override.steps || [],
      exclude: override.exclude,
      item: override.item,
      context: override.context,
    });
  // context: selectors and bare attribute names; state: [attribute, value] pairs.
  for (const value of Object.values(app.context)) {
    for (const name of selectorAttributes(value)) names.add(name);
    if (/^[a-z][a-z0-9-]*$/.test(value)) names.add(value);
  }
  for (const pairs of Object.values(app.state))
    for (const [attribute] of pairs) names.add(attribute);
  for (const value of Object.values(app.selectors))
    for (const name of selectorAttributes(value)) names.add(name);
  return {
    // CoSkin's own markers are never an app change worth rediscovery.
    attributes: [...names].filter((name) => !name.startsWith("data-coskin-")).sort(),
    nameScope: [...nameScope].join(","),
  };
}
/** @param {any} hotfix */
const policyId = (hotfix) =>
  typeof hotfix?.id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(hotfix.id)
    ? hotfix.id
    : "?";

// Owns one immutable policy generation. Discovery and painting have separate lifetimes.
export class AppCompatibility {
  /**
   * @param {string} appVersion
   * @param {CompatibilityHotfix | null} [hotfix]
   */
  constructor(appVersion, hotfix = null) {
    this.appVersion = appVersion;
    // The declarative DOM mapping for this app version (latest for unknown versions).
    this.app = selectAppProfile(APP, appVersion);
    // Only a release line a bundled profile describes runs every profile step.
    this.verified = profileVerified(this.app.reason);
    this.generation = 0;
    /** @type {{ id: string, error: string } | null} */
    this.rejected = null;
    /** @type {boolean} */
    this.applicable;
    /** @type {CompatibilityProfile} */
    this.profile;
    try {
      this.update(hotfix);
    } catch (error) {
      // A stored policy this renderer cannot use must not stop the controller:
      // set it aside, report it, and start with the built-in profiles.
      this.rejected = {
        id: policyId(hotfix),
        error: String(/** @type {{ message?: unknown }} */ (error)?.message ?? error).slice(0, 160),
      };
      this.update(null);
    }
  }
  /**
   * @param {CompatibilityHotfix | null} hotfix
   * @returns {CompatibilityDiagnostics}
   */
  update(hotfix) {
    if (this.disposed) throw Error("종료된 앱 호환 세션입니다.");
    /** @type {number[] | null} */
    let current = null;
    try {
      current = version(this.appVersion);
    } catch {
      /* Unknown app versions use guarded automatic discovery. */
    }
    let applicable = false;
    /** @type {CompatibilityHotfix | null} */
    let candidate = null;
    if (hotfix !== null && hotfix !== undefined) {
      // The version range decides first: a policy for other Codex versions is
      // kept for diagnostics but its details are neither compiled nor checked.
      hotfixContract(hotfix);
      applicable =
        !!current &&
        compare(current, version(hotfix.minAppVersion)) >= 0 &&
        compare(current, version(hotfix.maxAppVersion)) <= 0;
      candidate = applicable
        ? validateCompatibilityHotfix(hotfix)
        : structuredClone(hotfix);
    }
    const selected = applicable ? candidate : null;
    /** @type {Readonly<Record<string, TargetOverride>>} */
    const targets = deepFreeze(
      Object.fromEntries(
        Object.entries(selected?.targets || {}).flatMap(([name, entry]) => {
          const override = compileTarget(entry, current);
          return override ? [[name, override]] : [];
        }),
      ),
    );
    const vocabulary = matchVocabulary(this.app.profile, targets);
    /** @type {CompatibilityProfile} */
    this.profile = freezeProfile({
      shell: { ...defaultCompatibility.shell, ...selected?.strategies?.shell },
      pseudo: {
        ...defaultCompatibility.pseudo,
        ...selected?.strategies?.pseudo,
      },
      composerMask: {
        ...defaultCompatibility.composerMask,
        ...selected?.strategies?.composerMask,
      },
      anchors: selected?.anchors?.map(locatorSelector) || [],
      protect: selected?.protect?.map(locatorSelector) || [],
      messageAnchors: selected?.messageAnchors?.map(locatorSelector) || [],
      surfaceFixes:
        selected?.surfaceFixes?.map((/** @type {any} */ fix) =>
          Object.freeze({
            selector: locatorSelector(fix.locator),
            clear: Object.freeze([...fix.clear]),
          }),
        ) || [],
      paint: this.app.profile.paint,
      targets,
      // Hotfix candidates that are plain markers (no class prefix or label).
      targetSelectors: Object.values(targets)
        .flatMap((override) => override.steps || [])
        .filter((step) => step.selector && !step.names)
        .map((step) => /** @type {string} */ (step.selector)),
      observedAttributes: vocabulary.attributes,
      nameScope: vocabulary.nameScope,
    });
    this.hotfix = candidate;
    this.applicable = applicable;
    this.generation++;
    return this.diagnostics();
  }
  /** @returns {CompatibilityDiagnostics} */
  diagnostics() {
    return {
      appVersion: this.appVersion,
      hotfix: this.hotfix?.id || null,
      applicable: this.applicable,
      generation: this.generation,
      disposed: !!this.disposed,
      profile: this.app.profile.id,
      profileChain: [...this.app.profile.chain],
      profileReason: this.app.reason,
      verified: this.verified,
      rejected: this.rejected ? { ...this.rejected } : null,
      document: documentGeneration,
    };
  }
  dispose() {
    this.disposed = true;
  }
}
