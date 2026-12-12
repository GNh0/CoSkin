// @ts-check
import { appProfiles, latestAppProfile, selectAppProfile } from "./app-profiles.js";
const FORMAT = "coskin.app-compatibility";
const APP = "openai.codex.desktop";
/** @typedef {import("./locator.js").LocatorStep} LocatorStep */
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
 * @property {Readonly<Record<string, LocatorStep[]>>} targets
 * @property {readonly string[]} targetSelectors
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
// Hotfix entries for profile targets/anchors join the fallback chain right after
// the profile's primary tier. They name markers only: no selector text, no code.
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
const knownTargetNames = new Set(
  [...appProfiles.values()].flat().flatMap((profile) => [
    ...Object.keys(profile.targets),
    ...Object.keys(profile.anchors),
  ]),
);
/** @param {any} value */
function targetLocators(value) {
  if (value === undefined) return;
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("호환 대상 형식 오류");
  const names = Object.keys(value);
  if (names.length > 16) throw Error("호환 대상 개수 제한");
  for (const name of names) {
    if (!knownTargetNames.has(name)) throw Error("지원하지 않는 호환 대상: " + name);
    const list = value[name];
    if (!Array.isArray(list) || !list.length || list.length > 8)
      throw Error("호환 대상 표식 개수 제한");
    for (const locator of list) {
      fields(locator, ["tag", "attribute", "value", "classToken", "classPrefix", "role", "label"]);
      const kinds = ["attribute", "classToken", "classPrefix", "role", "label"].filter(
        (key) => locator[key] !== undefined,
      );
      if (kinds.length !== 1) throw Error("호환 대상 표식 종류 오류");
      if (locator.tag !== undefined && !targetTags.includes(locator.tag))
        throw Error("호환 표식 요소 오류");
      if (locator.value !== undefined && kinds[0] !== "attribute")
        throw Error("호환 표식 값 오류");
      if (kinds[0] === "attribute" || kinds[0] === "classToken")
        locators([{ ...locator, tag: undefined }]);
      else if (kinds[0] === "classPrefix") {
        if (
          typeof locator.classPrefix !== "string" ||
          !/^[a-zA-Z_][a-zA-Z0-9_-]{0,95}$/.test(locator.classPrefix)
        )
          throw Error("호환 표식 클래스 오류");
      } else if (kinds[0] === "role") {
        if (!targetRoles.includes(locator.role)) throw Error("호환 표식 역할 오류");
      } else if (
        typeof locator.label !== "string" ||
        !locator.label.trim() ||
        locator.label.length > 64 ||
        /[\u0000-\u001f\u007f]/.test(locator.label)
      )
        throw Error("호환 표식 이름 오류");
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
 * @param {any} value
 * @returns {CompatibilityHotfix | null}
 */
export function validateCompatibilityHotfix(value) {
  if (value === null) return null;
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
    this.generation = 0;
    /** @type {boolean} */
    this.applicable;
    /** @type {CompatibilityProfile} */
    this.profile;
    this.update(hotfix);
  }
  /**
   * @param {CompatibilityHotfix | null} hotfix
   * @returns {CompatibilityDiagnostics}
   */
  update(hotfix) {
    if (this.disposed) throw Error("종료된 앱 호환 세션입니다.");
    const candidate = validateCompatibilityHotfix(hotfix);
    let applicable = false;
    try {
      const current = version(this.appVersion);
      applicable =
        !!candidate &&
        compare(current, version(candidate.minAppVersion)) >= 0 &&
        compare(current, version(candidate.maxAppVersion)) <= 0;
    } catch {
      /* Unknown app versions use guarded automatic discovery. */
    }
    const selected = applicable ? candidate : null;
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
      targets: deepFreeze(
        Object.fromEntries(
          Object.entries(selected?.targets || {}).map(([name, /** @type {any[]} */ list]) => [
            name,
            list.map(targetStep),
          ]),
        ),
      ),
      targetSelectors: Object.values(selected?.targets || {})
        .flat()
        .filter((locator) => locator.classPrefix === undefined && locator.label === undefined)
        .map((locator) => /** @type {string} */ (targetStep(locator).selector)),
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
    };
  }
  dispose() {
    this.disposed = true;
  }
}
