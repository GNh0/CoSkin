// @ts-check
// Bundled app profiles: the declarative logical-target -> DOM mapping per app
// version. A profile applies to its minAppVersion "or newer" and may extend an
// older profile, so an unknown newer app version keeps the latest known mapping.
import codex26924 from "../../profiles/openai.codex.desktop/26.924.json" with { type: "json" };
import codex261209 from "../../profiles/openai.codex.desktop/26.1209.json" with { type: "json" };
import {
  CARDINALITIES,
  CONFIDENCES,
  EXPECTATIONS,
  FILTERS,
  HEURISTICS,
  SPEC_FIELDS,
  STEP_FIELDS,
  STEP_ID,
  STRATEGIES,
  UNVERIFIED_MODES,
} from "./locator.js";

/** @typedef {import("./locator.js").TargetSpec} TargetSpec */
/** @typedef {import("./locator.js").LocatorStep} LocatorStep */
/**
 * A raw profile document (profiles/<appId>/<version>.json): validated JSON.
 * @typedef {Record<string, any>} RawAppProfile
 */
/**
 * Codex DOM vocabulary below the adapter (profile "paint" section).
 * @typedef {object} ProfilePaint
 * @property {string} composerBody
 * @property {string} composerRail
 * @property {string} shell
 * @property {string} shellExempt
 * @property {string} surfaceClass
 * @property {string} mainFocus
 * @property {string} mainMarker
 * @property {string} mainShell
 * @property {string} paneShell
 * @property {string} pageGutter
 * @property {string} footer
 * @property {string} threadFooter
 * @property {string} footerObstacle
 * @property {string} timeline
 * @property {string} computer
 * @property {string} fileTree
 * @property {string} surfaceBacking
 * @property {string} workspace
 * @property {string} surfaceFade
 * @property {string} gradientBand
 * @property {string} titlebar
 * @property {string} summaryHeader
 * @property {string} summaryPanel
 * @property {string} composerVariant
 * @property {string} workspaceMarker
 * @property {string} sidebarDefault
 * @property {string} messagingShell
 * @property {string} contentBoundary
 * @property {string} timelineScroll
 * @property {string} fixScope
 * @property {string} workspaceRow
 * @property {string} featureFrame
 * @property {string} pageProtect
 * @property {string} pageLayout
 * @property {string} slateLayout
 * @property {string} pageSurfaceClass
 * @property {string} pageBackdrop
 * @property {string} sidebarPanel
 * @property {string} messageBubble
 * @property {string} messageProtect
 * @property {string} messageScope
 * @property {string} titlebarView
 * @property {string} greetingProtect
 * @property {string} nativeGreeting
 * @property {string} greetingMarkers
 * @property {string} greetingIcon
 * @property {string} homeSuggestion
 * @property {string} homeSuggestionRow
 * @property {string} homeScreen
 * @property {string} newTab
 * @property {string} embeddedHost
 * @property {string} windowControls
 * @property {string} mcpHost
 * @property {string} mcpGuestFrame
 * @property {string} mcpGuestShell
 * @property {string} mcpGuestClear
 * @property {string} mcpGuestProtect
 * @property {string[]} discoveryMarkers
 * @property {string} discoverySelf
 * @property {string} contentMarkers
 * @property {string[]} observedAttributes
 */
/**
 * A resolved (merged, validated, frozen) app profile.
 * @typedef {object} AppProfile
 * @property {string} id
 * @property {string} appId
 * @property {string} minAppVersion
 * @property {string[]} chain
 * @property {Record<string, string[]>} labels
 * @property {Record<string, string>} selectors
 * @property {Record<string, string>} context
 * @property {{ selected: string[][], disabled: string[][] }} state
 * @property {Record<string, TargetSpec>} anchors
 * @property {Record<string, TargetSpec>} targets
 * @property {ProfilePaint} paint
 * @property {Record<string, string[]>} patterns
 */
/** @typedef {[number, number, number, number]} AppVersion */

export const PROFILE_FORMAT = "coskin.app-profile";
const PROFILE_FIELDS = [
  "format",
  "formatVersion",
  "appId",
  "minAppVersion",
  "extends",
  "note",
  "labels",
  "selectors",
  "context",
  "state",
  "anchors",
  "destinations",
  "destinationTemplate",
  "targets",
  "paint",
  "patterns",
];

/**
 * [major, minor, build, revision] or null when the value is not a version.
 * @param {unknown} value
 * @returns {AppVersion | null}
 */
export function parseAppVersion(value) {
  if (typeof value !== "string" || !/^\d{1,5}(?:\.\d{1,5}){1,3}$/.test(value))
    return null;
  const parts = value.split(".").map(Number);
  if (parts.some((n) => n > 65535)) return null;
  return /** @type {AppVersion} */ ([...parts, ...Array(4 - parts.length).fill(0)]);
}
/**
 * @param {readonly number[]} a
 * @param {readonly number[]} b
 */
export function compareAppVersions(a, b) {
  for (let i = 0; i < 4; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

// Profiles are JSON data; a JSON copy also works in contexts without structuredClone.
/** @type {(value: any) => any} */
const clone = (value) =>
  value === undefined ? undefined : JSON.parse(JSON.stringify(value));
// Objects merge key by key, arrays and scalars replace, null removes.
/**
 * @param {any} base
 * @param {any} override
 * @returns {any}
 */
function merge(base, override) {
  if (override === undefined) return clone(base);
  if (override === null) return undefined;
  if (
    !override ||
    typeof override !== "object" ||
    Array.isArray(override) ||
    !base ||
    typeof base !== "object" ||
    Array.isArray(base)
  )
    return clone(override);
  const out = clone(base);
  for (const [key, value] of Object.entries(override)) {
    const merged = merge(out[key], value);
    if (merged === undefined) delete out[key];
    else out[key] = merged;
  }
  return out;
}

/**
 * @param {unknown} id
 * @param {string} message
 * @returns {never}
 */
function fail(id, message) {
  throw Error(`앱 프로파일 오류 (${id}): ${message}`);
}
/**
 * @param {string} id
 * @param {string} name
 * @param {any} step
 */
function checkStep(id, name, step) {
  if (!step || typeof step !== "object" || Array.isArray(step))
    fail(id, name + " 단계 형식");
  for (const key of Object.keys(step))
    if (!STEP_FIELDS.includes(key) && key !== "source")
      fail(id, name + " 단계 필드 " + key);
  if (!STRATEGIES.includes(step.strategy)) fail(id, name + " 전략 " + step.strategy);
  const kinds = ["selector", "from", "heuristic", "classPrefix"].filter(
    (key) => step[key] !== undefined,
  );
  if (!kinds.length) fail(id, name + " 단계에 찾을 대상이 없음");
  if (step.heuristic !== undefined && !HEURISTICS.includes(step.heuristic))
    fail(id, name + " 휴리스틱 " + step.heuristic);
  if (step.id !== undefined && (typeof step.id !== "string" || !STEP_ID.test(step.id)))
    fail(id, name + " 단계 id");
  if (step.confidence !== undefined && !CONFIDENCES.includes(step.confidence))
    fail(id, name + " confidence");
  if ((step.heuristic === "commonAncestor") !== (step.of !== undefined))
    fail(id, name + " commonAncestor 단계에는 of 필요");
  if (step.below !== undefined && step.heuristic !== "commonAncestor")
    fail(id, name + " below는 commonAncestor 전용");
  if (
    step.of !== undefined &&
    (!Array.isArray(step.of) ||
      step.of.length < 2 ||
      step.of.length > 4 ||
      step.of.some((/** @type {unknown} */ other) => typeof other !== "string" || other === name))
  )
    fail(id, name + " of");
  if (step.below !== undefined && (typeof step.below !== "string" || step.below === name))
    fail(id, name + " below");
  if (step.from !== undefined && !step.closest && !step.ancestorContaining)
    fail(id, name + " from 단계에 closest/ancestorContaining 필요");
  if (
    step.classPrefix !== undefined &&
    !/^[a-zA-Z_][a-zA-Z0-9_-]{0,95}$/.test(step.classPrefix)
  )
    fail(id, name + " 클래스 접두");
  for (const key of [
    "selector",
    "from",
    "closest",
    "ancestorContaining",
    "onlyWithout",
    "requires",
  ])
    if (step[key] !== undefined && (typeof step[key] !== "string" || !step[key]))
      fail(id, name + " " + key);
  if (step.names !== undefined && typeof step.names !== "string" && !Array.isArray(step.names))
    fail(id, name + " names");
}
/**
 * @param {string} id
 * @param {string} name
 * @param {any} spec
 * @param {Record<string, string[]> | undefined} labels
 */
function checkSpec(id, name, spec, labels) {
  if (!spec || typeof spec !== "object") fail(id, name + " 형식");
  for (const key of Object.keys(spec))
    if (!SPEC_FIELDS.includes(key)) fail(id, name + " 필드 " + key);
  if (!CARDINALITIES.includes(spec.cardinality)) fail(id, name + " cardinality");
  if (spec.expect !== undefined && !EXPECTATIONS.includes(spec.expect))
    fail(id, name + " expect");
  if (spec.unverified !== undefined && !UNVERIFIED_MODES.includes(spec.unverified))
    fail(id, name + " unverified");
  for (const filter of spec.filter || [])
    if (!(filter in FILTERS)) fail(id, name + " 필터 " + filter);
  if (!Array.isArray(spec.chain) || !spec.chain.length) fail(id, name + " chain");
  const ids = new Set();
  for (const entry of spec.chain)
    for (const step of Array.isArray(entry) ? entry : [entry]) {
      checkStep(id, name, step);
      if (typeof step.names === "string" && !labels?.[step.names])
        fail(id, name + " 라벨 " + step.names);
      if (step.id !== undefined) {
        if (ids.has(step.id)) fail(id, name + " 단계 id 중복 " + step.id);
        ids.add(step.id);
      }
    }
}
/**
 * Names a commonAncestor step joins must be declared by the same profile.
 * @param {string} id
 * @param {Record<string, TargetSpec>} specs every target and anchor
 */
function checkReferences(id, specs) {
  for (const [name, spec] of Object.entries(specs))
    for (const entry of spec.chain)
      for (const step of Array.isArray(entry) ? entry : [entry])
        for (const other of [...(step.of || []), ...(step.below ? [step.below] : [])])
          if (!specs[other]) fail(id, name + " 참조 " + other);
}

/**
 * @param {RawAppProfile[]} list
 * @param {RawAppProfile} profile
 * @param {string[]} [seen]
 * @returns {RawAppProfile[]}
 */
function resolveChain(list, profile, seen = []) {
  if (seen.includes(profile.minAppVersion))
    fail(profile.minAppVersion, "상속 순환");
  if (profile.extends === undefined) return [profile];
  const parent = list.find((p) => p.minAppVersion === profile.extends);
  if (!parent) fail(profile.minAppVersion, "상위 프로파일 없음 " + profile.extends);
  if (
    compareAppVersions(
      /** @type {AppVersion} */ (parseAppVersion(parent.minAppVersion)),
      /** @type {AppVersion} */ (parseAppVersion(profile.minAppVersion)),
    ) >= 0
  )
    fail(profile.minAppVersion, "상위 프로파일은 더 낮은 버전이어야 함");
  return [...resolveChain(list, parent, [...seen, profile.minAppVersion]), profile];
}

/**
 * Merge a profile with the profiles it extends and expand destination templates.
 * @param {RawAppProfile[]} list
 * @param {RawAppProfile} profile
 * @returns {AppProfile}
 */
export function resolveAppProfile(list, profile) {
  const chain = resolveChain(list, profile);
  /** @type {RawAppProfile} */
  let merged = {};
  for (const part of chain) {
    const { extends: _parent, note: _note, ...body } = part;
    merged = merge(merged, body);
  }
  /** @type {Record<string, TargetSpec>} */
  const targets = { ...merged.targets };
  // Destination targets take the template unless the profile spells them out.
  for (const [target, destination] of Object.entries(merged.destinations || {}))
    if (!targets[target])
      targets[target] = JSON.parse(
        JSON.stringify(merged.destinationTemplate).replaceAll(
          "{destination}",
          destination,
        ),
      );
  const id = profile.appId + "@" + profile.minAppVersion;
  for (const [name, list] of Object.entries(merged.patterns || {}))
    if (
      !Array.isArray(list) ||
      list.some((source) => typeof source !== "string" || source.length > 200)
    )
      fail(id, "패턴 " + name);
    else for (const source of list) new RegExp(source);
  for (const [name, spec] of Object.entries(targets))
    checkSpec(id, name, spec, merged.labels);
  for (const [name, spec] of Object.entries(merged.anchors || {}))
    checkSpec(id, name, spec, merged.labels);
  for (const [name, spec] of Object.entries(merged.anchors || {}))
    if (spec.within && !merged.anchors[spec.within])
      fail(id, name + " within " + spec.within);
  checkReferences(id, { ...targets, ...merged.anchors });
  return deepFreeze({
    id,
    appId: profile.appId,
    minAppVersion: profile.minAppVersion,
    chain: chain.map((part) => part.minAppVersion),
    labels: merged.labels || {},
    selectors: merged.selectors || {},
    context: merged.context || {},
    state: merged.state || { selected: [], disabled: [] },
    anchors: merged.anchors || {},
    targets,
    paint: merged.paint || {},
    patterns: merged.patterns || {},
  });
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
 * Validate a list of raw profiles and index them by app, oldest first.
 * @param {readonly RawAppProfile[]} rawProfiles
 * @returns {Map<string, AppProfile[]>}
 */
export function buildProfileRegistry(rawProfiles) {
  /** @type {Map<string, RawAppProfile[]>} */
  const byApp = new Map();
  for (const raw of rawProfiles) {
    if (!raw || typeof raw !== "object") fail("?", "형식");
    for (const key of Object.keys(raw))
      if (!PROFILE_FIELDS.includes(key)) fail(raw.minAppVersion, "필드 " + key);
    if (raw.format !== PROFILE_FORMAT || raw.formatVersion !== 1)
      fail(raw.minAppVersion, "형식 버전");
    if (typeof raw.appId !== "string" || !/^[a-z][a-z0-9.-]{0,95}$/.test(raw.appId))
      fail(raw.minAppVersion, "appId");
    if (!parseAppVersion(raw.minAppVersion)) fail(raw.minAppVersion, "minAppVersion");
    const list = byApp.get(raw.appId) || [];
    if (list.some((p) => p.minAppVersion === raw.minAppVersion))
      fail(raw.minAppVersion, "중복 버전");
    list.push(raw);
    byApp.set(raw.appId, list);
  }
  const registry = new Map();
  for (const [appId, list] of byApp) {
    list.sort((a, b) =>
      compareAppVersions(
        /** @type {AppVersion} */ (parseAppVersion(a.minAppVersion)),
        /** @type {AppVersion} */ (parseAppVersion(b.minAppVersion)),
      ),
    );
    registry.set(
      appId,
      list.map((raw) => resolveAppProfile(list, raw)),
    );
  }
  return registry;
}

export const appProfiles = buildProfileRegistry([codex26924, codex261209]);

/**
 * Choose the profile for an app version: the newest profile whose
 * minAppVersion is not above it. An unknown or unparsable version gets the
 * latest profile; a version older than every profile gets the oldest one.
 */
/**
 * @param {string} appId
 * @param {unknown} appVersion
 * @param {Map<string, AppProfile[]>} [registry]
 * @returns {{ profile: AppProfile, reason: string, latest: string }}
 */
export function selectAppProfile(appId, appVersion, registry = appProfiles) {
  const list = registry.get(appId);
  if (!list?.length) throw Error("앱 프로파일 없음: " + appId);
  const latest = /** @type {AppProfile} */ (list.at(-1));
  const version = parseAppVersion(appVersion);
  if (!version)
    return { profile: latest, reason: "unknown-version", latest: latest.minAppVersion };
  const applicable = list.filter(
    (p) => compareAppVersions(/** @type {AppVersion} */ (parseAppVersion(p.minAppVersion)), version) <= 0,
  );
  if (!applicable.length)
    return { profile: list[0], reason: "older-than-profiles", latest: latest.minAppVersion };
  const profile = /** @type {AppProfile} */ (applicable.at(-1));
  const base = /** @type {AppVersion} */ (parseAppVersion(profile.minAppVersion));
  // A later release line (first two parts) than the newest profile describes.
  const newer =
    profile === latest &&
    (version[0] !== base[0] || version[1] !== base[1]);
  return {
    profile,
    reason: newer ? "newer-than-profiles" : "range",
    latest: latest.minAppVersion,
  };
}

/**
 * Whether a bundled profile describes this app version's release line
 * (selectAppProfile reason "range"). Anything else runs only high-confidence
 * profile steps until a profile or a signed hotfix covers it.
 * @param {string} reason
 */
export const profileVerified = (reason) => reason === "range";

/**
 * @param {string} appId
 * @param {Map<string, AppProfile[]>} [registry]
 * @returns {AppProfile}
 */
export function latestAppProfile(appId, registry = appProfiles) {
  return /** @type {AppProfile} */ (/** @type {AppProfile[]} */ (registry.get(appId)).at(-1));
}
