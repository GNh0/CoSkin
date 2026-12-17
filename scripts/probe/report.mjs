// Pure parts of `coskin probe`: pipe naming and framing, reading the resident's
// health reply, turning a DOM fingerprint into a fixture, and resolving the
// app profile against that fixture (diff report + draft suggestions).
import crypto from "node:crypto";
import path from "node:path";
import { documentFromSnapshot } from "./snapshot-dom.mjs";
import {
  appProfiles,
  parseAppVersion,
  profileVerified,
  selectAppProfile,
} from "../../src/renderer/app-profiles.js";
import { Locator, stepSelector } from "../../src/renderer/locator.js";
import { featurePageContentRoots } from "../../src/renderer/page-surfaces.js";
import { discoverMessageSurfaces } from "../../src/renderer/component-discovery.js";
import { PaintSnapshot } from "../../src/renderer/surface-discovery.js";
import { FINGERPRINT_FORMAT } from "../../src/renderer/dom-fingerprint.js";

export const APP_ID = "openai.codex.desktop";

/** Resident pipe: CoSkin- + SHA-256("DOMAIN\\user" + "\n" + upper-case normalized store path). */
export function pipeName(identity, storePath) {
  const store = path.win32.normalize(storePath).replace(/\\+$/, "").toUpperCase();
  const key = crypto
    .createHash("sha256")
    .update(identity + "\n" + store, "utf8")
    .digest("hex")
    .toUpperCase();
  return "\\\\.\\pipe\\CoSkin-" + key;
}
/** 4-byte little-endian length + UTF-8 JSON. */
export function encodeFrame(value) {
  const body = Buffer.from(JSON.stringify(value), "utf8");
  const head = Buffer.alloc(4);
  head.writeInt32LE(body.length, 0);
  return Buffer.concat([head, body]);
}
/** The first complete frame in a buffer, or null if more bytes are needed. */
export function decodeFrame(buffer) {
  if (buffer.length < 4) return null;
  const length = buffer.readInt32LE(0);
  if (length < 0 || length > 256 * 1024 * 1024) throw Error("bad frame length " + length);
  if (buffer.length < 4 + length) return null;
  return {
    value: JSON.parse(buffer.subarray(4, 4 + length).toString("utf8")),
    rest: buffer.subarray(4 + length),
  };
}
export function healthRequest() {
  return { version: 1, command: { op: "health", domProbe: true, compatibilityDiagnostics: true } };
}

/**
 * Per renderer window: app version (from compatibility diagnostics), the
 * locator report if the renderer has one, and where its DOM probe is. Current
 * hosts write both reports to files and reply with a summary, the file path
 * and a window key (CDP target or renderer id); older hosts sent the
 * compatibility report and the probe inline.
 */
export function windowsFromHealth(health) {
  const windows = new Map();
  const entry = (item) => {
    const id = item.window ?? item.rendererId ?? "?";
    if (!windows.has(id)) windows.set(id, { rendererId: id });
    return windows.get(id);
  };
  for (const item of health?.compatibilityDiagnostics || []) {
    const window = entry(item);
    const compatibility = item.compatibility || {};
    window.appVersion = compatibility.policy?.appVersion ?? item.summary?.appVersion ?? null;
    window.locator = compatibility.locator ?? null;
    window.policy = compatibility.policy ?? null;
    if (item.summary) window.compatibilitySummary = item.summary;
    if (item.path) window.compatibilityPath = item.path;
    if (item.error) window.compatibilityError = item.error;
  }
  for (const item of health?.domProbe || []) {
    const window = entry(item);
    if (item.path) window.probePath = item.path;
    if (item.probe) window.probe = item.probe;
    if (item.error) window.probeError = item.error;
  }
  return [...windows.values()];
}

const PLACEHOLDER = /^x*$/;
/** Throw if a fixture carries text that is neither a placeholder nor a known UI string. */
export function assertNoPrivateText(fixture, known = new Set()) {
  const visit = (node) => {
    if (typeof node === "string") {
      if (!PLACEHOLDER.test(node) && !known.has(node)) throw Error("fixture carries text: " + node.length + " chars");
      return;
    }
    const [, attributes = {}, ...children] = node;
    for (const name of ["aria-label", "title"])
      if (typeof attributes[name] === "string" && !/^#\d+$/.test(attributes[name]) && !known.has(attributes[name].trim()))
        throw Error("fixture carries a label: " + name);
    children.forEach(visit);
  };
  fixture.body.forEach(visit);
  return true;
}
export function knownStrings(profile) {
  return new Set(Object.values(profile.labels || {}).flat());
}

/** Fixture file content from a renderer fingerprint. */
export function fixtureFromFingerprint(fingerprint, { appId = APP_ID, appVersion, capturedAt } = {}) {
  if (fingerprint?.format !== FINGERPRINT_FORMAT || fingerprint.formatVersion !== 1 || !Array.isArray(fingerprint.body))
    throw Error("not a DOM fingerprint");
  const fixture = {
    app: appId,
    version: appVersion || "unknown",
    note:
      "Captured by coskin probe" +
      (capturedAt ? " at " + capturedAt : "") +
      ". Text is replaced by placeholders; free-text attribute values keep only a marker prefix and length." +
      (fingerprint.truncated ? " Truncated at " + fingerprint.nodes + " nodes." : ""),
    viewport: fingerprint.viewport,
    body: fingerprint.body,
  };
  const { profile } = selectAppProfile(appId, fixture.version);
  assertNoPrivateText(fixture, knownStrings(profile));
  return fixture;
}
/** profiles/fixtures/<appId>/<version>/dom.json under a workspace. */
export function fixturePath(workspace, appId, appVersion) {
  if (!parseAppVersion(appVersion)) throw Error("app version needed for the fixture path");
  return path.join(workspace, "profiles", "fixtures", appId, appVersion, "dom.json");
}

function heuristicsFor(profile) {
  const compatibility = {
    protect: [],
    messageAnchors: [],
    anchors: [],
    surfaceFixes: [],
    paint: profile.paint,
  };
  return {
    featurePageContent: (scope) => featurePageContentRoots(scope),
    messageSurfaces: (scope) => discoverMessageSurfaces(scope, compatibility, new PaintSnapshot()),
  };
}
const attributeNames = (selector) => [...(selector || "").matchAll(/\[([a-z][a-z0-9-]*)/g)].map((m) => m[1]);
const classPrefixes = (selector) => [...(selector || "").matchAll(/_[A-Z][A-Za-z0-9]*_/g)].map((m) => m[0]);

/** data-* names and CSS-module class prefixes present in a document. */
export function domVocabulary(document) {
  const attributes = new Map(),
    prefixes = new Map();
  for (const el of document.querySelectorAll("*")) {
    for (const { name } of el.attributes)
      if (name.startsWith("data-") && name !== "data-fixture-id") attributes.set(name, (attributes.get(name) || 0) + 1);
    for (const token of (el.getAttribute("class") || "").split(/\s+/)) {
      const module = /^(_[A-Z][A-Za-z0-9]*_)[a-z0-9]{3,8}_\d+$/.exec(token);
      if (module) prefixes.set(module[1], (prefixes.get(module[1]) || 0) + 1);
    }
  }
  return { attributes, prefixes };
}
function commonPrefix(a, b) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}
/** Hooks the profile names but the page lacks, with similar names the page has. */
export function suggestFor(spec, vocabulary) {
  const wanted = new Set(),
    wantedClasses = new Set();
  for (const entry of spec.chain)
    for (const step of Array.isArray(entry) ? entry : [entry]) {
      for (const selector of [stepSelector(step), step.from, step.requires])
        for (const name of attributeNames(selector)) if (name.startsWith("data-")) wanted.add(name);
      if (step.classPrefix) wantedClasses.add(step.classPrefix);
      for (const prefix of classPrefixes(stepSelector(step))) wantedClasses.add(prefix);
    }
  const suggestions = [];
  for (const name of wanted) {
    if (vocabulary.attributes.has(name)) continue;
    const similar = [...vocabulary.attributes.keys()]
      .map((other) => [other, commonPrefix(name, other)])
      .filter(([, length]) => length >= 12)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([other]) => other);
    suggestions.push({ missing: name, similar, locators: similar.map((attribute) => ({ attribute })) });
  }
  for (const prefix of wantedClasses) {
    if (vocabulary.prefixes.has(prefix)) continue;
    const stem = prefix.slice(1, -1).toLowerCase();
    const similar = [...vocabulary.prefixes.keys()].filter((other) => {
      const name = other.slice(1, -1).toLowerCase();
      return name.includes(stem) || stem.includes(name);
    });
    suggestions.push({ missing: prefix, similar, locators: similar.map((classPrefix) => ({ classPrefix })) });
  }
  return suggestions;
}

/**
 * Resolve every profile target and anchor on a fixture: status, matched
 * strategy, expectation mismatches, and draft hotfix locators for misses.
 */
export function buildReport(fixture, { appId = APP_ID, appVersion = fixture.version, registry = appProfiles } = {}) {
  const document = documentFromSnapshot(fixture);
  const { profile, reason } = selectAppProfile(appId, appVersion, registry);
  // Unverified (newer) Codex: the report shows what the renderer would really use.
  const locator = new Locator(document, profile, { heuristics: heuristicsFor(profile), verified: profileVerified(reason) });
  const report = {
    app: appId,
    appVersion,
    profile: profile.id,
    profileChain: [...profile.chain],
    profileReason: reason,
    targets: {},
    anchors: {},
    expectations: [],
    draft: {},
  };
  for (const name of [...Object.keys(profile.targets), ...Object.keys(profile.anchors)]) {
    const result = locator.resolve(name);
    const entry = {
      status: result.status,
      count: result.status === "ambiguous" ? result.candidates.length : result.elements.length,
      strategy: result.strategy,
      tier: result.tier,
      fallback: result.fallback,
      expect: result.expect,
    };
    (result.kind === "anchor" ? report.anchors : report.targets)[name] = entry;
    if (entry.expect === "core" && entry.status !== "found")
      report.expectations.push({ name, problem: "core-" + entry.status });
    else if (entry.expect === "legacy" && entry.status === "found")
      report.expectations.push({ name, problem: "legacy-present" });
    else if (entry.status === "ambiguous") report.expectations.push({ name, problem: "ambiguous" });
    else if (entry.fallback) report.expectations.push({ name, problem: "fallback-" + entry.strategy });
  }
  const vocabulary = domVocabulary(document);
  for (const name of [...Object.keys(profile.targets), ...Object.keys(profile.anchors)]) {
    const entry = report.targets[name] || report.anchors[name];
    // Drafts for broken core hooks and for anything resolved only by a fallback.
    if (entry.status === "found" && !entry.fallback) continue;
    if (entry.expect !== "core" && !entry.fallback && entry.status !== "ambiguous") continue;
    const suggestions = suggestFor(profile.targets[name] || profile.anchors[name], vocabulary);
    if (suggestions.length) report.draft[name] = suggestions;
  }
  report.summary = locator.health().summary;
  return report;
}

/** Report from a DOM probe of an older renderer (no fingerprint): its own target counts. */
export function legacyReport(probe, { appId = APP_ID, appVersion } = {}) {
  const { profile, reason } = selectAppProfile(appId, appVersion);
  const counts = probe?.targets || {};
  const report = {
    app: appId,
    appVersion,
    profile: profile.id,
    profileReason: reason,
    legacy: true,
    targets: {},
    expectations: [],
    markers: [],
  };
  for (const [name, spec] of Object.entries(profile.targets)) {
    const count = counts[name] || 0;
    report.targets[name] = { status: count ? "found" : "missing", count, expect: spec.expect || "situational" };
    if (spec.expect === "core" && !count) report.expectations.push({ name, problem: "core-missing" });
    if (spec.expect === "legacy" && count) report.expectations.push({ name, problem: "legacy-present" });
  }
  // Marker attribute names seen anywhere in the probe's element descriptions.
  const markers = new Set();
  // Only attribute-name fields are read; text clips in the probe are ignored.
  const visit = (value) => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === "object") {
      if (value.attributes && typeof value.attributes === "object")
        for (const name of Object.keys(value.attributes)) if (name.startsWith("data-")) markers.add(name);
      for (const key of ["attrs", "host"])
        if (typeof value[key] === "string")
          for (const match of value[key].matchAll(/\bdata-[a-z][a-z0-9-]*/g)) markers.add(match[0]);
      for (const [key, child] of Object.entries(value)) if (key !== "attributes") visit(child);
    }
  };
  visit(probe);
  report.markers = [...markers].sort();
  return report;
}

/** Human summary (no DOM text: names, statuses and strategies only). */
export function formatReport(report) {
  const lines = [
    `${report.app} ${report.appVersion} → profile ${report.profile} (${report.profileReason})${report.legacy ? " [older renderer: adapter counts only]" : ""}`,
  ];
  const row = (name, entry) =>
    `  ${entry.status === "found" ? "✓" : entry.status === "ambiguous" ? "?" : "·"} ${name.padEnd(28)} ${entry.status.padEnd(9)} ${String(entry.count).padStart(3)}  ${entry.expect.padEnd(11)} ${entry.strategy ? entry.strategy + (entry.fallback ? " (fallback, tier " + entry.tier + ")" : "") : ""}`;
  lines.push("targets:");
  for (const [name, entry] of Object.entries(report.targets)) lines.push(row(name, entry));
  if (report.anchors && Object.keys(report.anchors).length) {
    lines.push("anchors:");
    for (const [name, entry] of Object.entries(report.anchors)) lines.push(row(name, entry));
  }
  lines.push(
    report.expectations.length
      ? "expectation issues: " + report.expectations.map(({ name, problem }) => `${name}=${problem}`).join(", ")
      : "expectation issues: none",
  );
  for (const [name, suggestions] of Object.entries(report.draft || {}))
    for (const { missing, similar } of suggestions)
      lines.push(`  draft ${name}: ${missing} absent${similar.length ? "; page has " + similar.join(", ") : ""}`);
  if (report.markers?.length) lines.push("markers seen: " + report.markers.length);
  return lines.join("\n");
}
