import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import { FakeElement, byFixtureId, documentFromSnapshot, loadDomSnapshot } from "./dom-fixture.mjs";
import {
  assertNoPrivateText,
  buildReport,
  decodeFrame,
  encodeFrame,
  fixtureFromFingerprint,
  fixturePath,
  formatReport,
  healthRequest,
  legacyReport,
  pipeName,
  windowsFromHealth,
} from "../scripts/probe/report.mjs";
import { domFingerprint, redactValue } from "../src/renderer/dom-fingerprint.js";
import { fingerprintOptions } from "../src/renderer/dom-probe.js";
import { latestAppProfile } from "../src/renderer/app-profiles.js";
import { CodexAdapter } from "../src/renderer/adapter.js";

globalThis.Element ??= FakeElement;
const profile = latestAppProfile("openai.codex.desktop");
const fixtureFile = path.join(process.cwd(), "profiles/fixtures/openai.codex.desktop/26.1209/dom.json");
const capture = (document) =>
  fixtureFromFingerprint(domFingerprint(document, fingerprintOptions(profile)), { appVersion: "26.1209.22210" });

test("the pipe name follows the resident's identity + normalized store hash", () => {
  const expected = crypto
    .createHash("sha256")
    .update("DESKTOP-A1FQE5F\\User\nC:\\USERS\\USER\\APPDATA\\LOCAL\\COSKIN")
    .digest("hex")
    .toUpperCase();
  assert.equal(pipeName("test", "./.tmp/store"), pipeName("test", path.win32.resolve("./.tmp/store")));
  for (const store of ["C:\\Users\\User\\AppData\\Local\\CoSkin", "C:\\Users\\User\\AppData\\Local\\CoSkin\\", "C:/Users/User/AppData/Local/CoSkin"])
    assert.equal(pipeName("DESKTOP-A1FQE5F\\User", store), "\\\\.\\pipe\\CoSkin-" + expected);
  assert.deepEqual(healthRequest(), { version: 1, command: { op: "health", domProbe: true, compatibilityDiagnostics: true } });
});

test("frames are 4-byte little-endian length plus UTF-8 JSON and may arrive split", () => {
  const frame = encodeFrame({ ok: true, text: "검색" });
  assert.equal(frame.readInt32LE(0), frame.length - 4);
  assert.equal(decodeFrame(frame.subarray(0, 3)), null);
  assert.equal(decodeFrame(frame.subarray(0, frame.length - 1)), null);
  const two = Buffer.concat([frame, encodeFrame([1])]);
  const first = decodeFrame(two);
  assert.deepEqual(first.value, { ok: true, text: "검색" });
  assert.deepEqual(decodeFrame(first.rest).value, [1]);
  const bad = Buffer.alloc(4);
  bad.writeInt32LE(-1, 0);
  assert.throws(() => decodeFrame(bad));
});

test("health replies from old and new hosts map to windows with version, locator and probe", () => {
  const windows = windowsFromHealth({
    ok: true,
    compatibilityDiagnostics: [
      { rendererId: 1, compatibility: { policy: { appVersion: "26.1209.22210" }, locator: { summary: {} } } },
      { rendererId: 2, error: "Timeout" },
    ],
    domProbe: [
      { rendererId: 1, path: "C:\\store\\diagnostics\\dom-probe-1.json" },
      { rendererId: 2, probe: { targets: {} } },
    ],
  });
  assert.deepEqual(windows[0], {
    rendererId: 1,
    appVersion: "26.1209.22210",
    locator: { summary: {} },
    policy: { appVersion: "26.1209.22210" },
    probePath: "C:\\store\\diagnostics\\dom-probe-1.json",
  });
  assert.equal(windows[1].compatibilityError, "Timeout");
  assert.deepEqual(windows[1].probe, { targets: {} });
  assert.deepEqual(windowsFromHealth({ ok: true }), []);
  // Current hosts: reports in files, windows keyed by CDP target even when renderer ids are 0.
  const current = windowsFromHealth({
    ok: true,
    compatibilityDiagnostics: [
      { rendererId: 0, window: "tA1", path: "C:\\store\\diagnostics\\compatibility-tA1-d1.json", summary: { appVersion: "26.1209.22210" } },
      { rendererId: 0, window: "tB2", path: "C:\\store\\diagnostics\\compatibility-tB2-d2.json", summary: { appVersion: "26.1209.22210" } },
    ],
    domProbe: [
      { rendererId: 0, window: "tA1", path: "C:\\store\\diagnostics\\dom-probe-tA1-d1.json" },
      { rendererId: 0, window: "tB2", path: "C:\\store\\diagnostics\\dom-probe-tB2-d2.json" },
    ],
  });
  assert.equal(current.length, 2);
  assert.deepEqual(current[1], {
    rendererId: "tB2",
    appVersion: "26.1209.22210",
    locator: null,
    policy: null,
    compatibilitySummary: { appVersion: "26.1209.22210" },
    compatibilityPath: "C:\\store\\diagnostics\\compatibility-tB2-d2.json",
    probePath: "C:\\store\\diagnostics\\dom-probe-tB2-d2.json",
  });
});

test("fingerprint → fixture keeps the structure the adapter needs and none of the text", () => {
  const { document } = loadDomSnapshot(fixtureFile);
  const fixture = capture(document);
  const json = JSON.stringify(fixture);
  for (const text of ["Fix the build", "Write tests", "Trip plan", "Hello", "Message Codex", "CustomCodex"])
    assert.ok(!json.includes(text), text);
  assert.ok(json.includes('"aria-label":"Search"'));
  assert.equal(fixture.version, "26.1209.22210");
  assert.equal(
    fixturePath("/ws", "openai.codex.desktop", "26.1209.22210"),
    path.join("/ws", "profiles", "fixtures", "openai.codex.desktop", "26.1209.22210", "dom.json"),
  );
  assert.throws(() => fixturePath("/ws", "openai.codex.desktop", "unknown"));
  // The captured fixture drives the adapter to the same targets as the source DOM.
  const discover = (doc) => {
    const adapter = new CodexAdapter(doc, "26.1209.22210");
    const finish = adapter.paintDiscovery.beginPass();
    try {
      return adapter.discover().map(({ target, el, item, context }) => [target, el.getAttribute("data-fixture-id"), item, context]);
    } finally {
      finish();
    }
  };
  assert.deepEqual(discover(documentFromSnapshot(fixture)), discover(loadDomSnapshot(fixtureFile).document));
});

test("labels and free-text values inside chats are redacted, markers keep their prefix", () => {
  const { document } = loadDomSnapshot(fixtureFile);
  const row = byFixtureId(document, "thread-second");
  row.children[0].setAttribute("aria-label", "Search");
  row.setAttribute("data-thread-title", "Quarterly plan for the client");
  const editor = byFixtureId(document, "composer-editor");
  editor.append(new FakeElement(document, "p", {}));
  editor.children[0].append("private draft");
  const tab = new FakeElement(document, "div", { "data-tab-id": "text-editor:C:/Users/User/secret.ts", $rect: [0, 0, 10, 10] });
  byFixtureId(document, "summary").append(tab);
  const fixture = capture(document);
  const json = JSON.stringify(fixture);
  assert.ok(!json.includes("Quarterly") && !json.includes("private draft") && !json.includes("secret"));
  assert.equal(redactValue("text-editor:C:/Users/User/secret.ts"), "text-editor:#23");
  assert.equal(redactValue("Groceries", "data-app-action-sidebar-thread-title"), "#9");
  assert.equal(redactValue("Quarterly plan"), "#14");
  assert.equal(redactValue("local:01a0", "data-app-action-sidebar-thread-id"), "local:01a0");
  const find = (nodes, id) => {
    for (const node of nodes) {
      if (typeof node === "string") continue;
      if (node[1]["data-fixture-id"] === id) return node;
      const found = find(node.slice(2), id);
      if (found) return found;
    }
    return null;
  };
  // A known label inside a chat row is still treated as private.
  assert.equal(find(fixture.body, "thread-second")[2][1]["aria-label"], "#6");
  assert.equal(find(fixture.body, "composer-editor")[1].$omitted, 1);
  assert.throws(() => assertNoPrivateText({ body: [["div", {}, "private draft"]] }));
  assert.throws(() => assertNoPrivateText({ body: [["button", { title: "Quarterly plan" }]] }));
  assert.ok(assertNoPrivateText({ body: [["button", { title: "#14" }, "xxxx"]] }));
});

test("the report resolves every profile entry on a captured fixture and flags expectation issues", () => {
  const report = buildReport(capture(loadDomSnapshot(fixtureFile).document));
  assert.equal(report.profile, "openai.codex.desktop@26.1209");
  assert.equal(report.profileReason, "range");
  assert.deepEqual(report.expectations, []);
  assert.deepEqual(report.summary.missing, []);
  for (const name of ["app.background", "main.surface", "sidebar.surface", "composer.surface", "sidebar.thread-row"])
    assert.equal(report.targets[name].status, "found", name);
  assert.equal(report.targets["navigation.bar"].expect, "legacy");
  assert.equal(report.anchors["sidebar.entry-anchor"].strategy, "aria");
  assert.deepEqual(report.draft, {});
  const text = formatReport(report);
  assert.match(text, /expectation issues: none/);
  assert.ok(!text.includes("Fix the build"));
});

test("a renamed marker shows up as a fallback with draft locators naming the page's similar hooks", () => {
  const { document } = loadDomSnapshot(fixtureFile);
  for (const el of document.querySelectorAll("[data-app-shell-main-surface]")) {
    el.setAttribute("data-app-shell-main-pane", el.getAttribute("data-app-shell-main-surface"));
    el.removeAttribute("data-app-shell-main-surface");
  }
  for (const el of document.querySelectorAll("[data-app-shell-focus-area]")) el.removeAttribute("data-app-shell-focus-area");
  for (const el of document.querySelectorAll("[data-app-shell-left-panel-appearance]"))
    el.removeAttribute("data-app-shell-left-panel-appearance");
  const report = buildReport(capture(document), { appVersion: "27.101.3" });
  assert.equal(report.profileReason, "newer-than-profiles");
  assert.equal(report.targets["sidebar.surface"].strategy, "structure");
  assert.ok(report.expectations.some(({ name, problem }) => name === "sidebar.surface" && problem === "fallback-structure"));
  const main = report.draft["main.surface"].find(({ missing }) => missing === "data-app-shell-main-surface");
  assert.deepEqual(main.locators[0], { attribute: "data-app-shell-main-pane" });
  assert.ok(report.draft["sidebar.surface"].some(({ missing }) => missing === "data-app-shell-left-panel-appearance"));
  assert.match(formatReport(report), /draft main\.surface: data-app-shell-main-surface absent; page has data-app-shell-main-pane/);
});

test("older renderers without a fingerprint get a report from their own counts and marker names only", () => {
  const probe = {
    targets: { "app.background": 1, "sidebar.surface": 1, "navigation.bar": 1 },
    sidebar: { marked: [{ text: "data-secret title", attributes: { "data-app-action-sidebar-thread-row": "", role: "x" } }] },
    threadRows: [{ attrs: "data-app-action-sidebar-thread-id data-sidebar-archive-thread-id role", text: { chain: [] } }],
  };
  const report = legacyReport(probe, { appVersion: "26.1209.22210" });
  assert.equal(report.legacy, true);
  assert.equal(report.targets["app.background"].status, "found");
  assert.deepEqual(
    report.expectations.map(({ name, problem }) => name + ":" + problem).sort(),
    ["main.surface:core-missing", "navigation.bar:legacy-present"],
  );
  assert.deepEqual(report.markers, [
    "data-app-action-sidebar-thread-id",
    "data-app-action-sidebar-thread-row",
    "data-sidebar-archive-thread-id",
  ]);
  assert.match(formatReport(report), /older renderer/);
  assert.equal(legacyReport(null, { appVersion: "unknown" }).profileReason, "unknown-version");
});

test("the fingerprint stops at its time budget instead of timing out the host request", () => {
  const profile = latestAppProfile("openai.codex.desktop");
  const { document } = loadDomSnapshot(fixtureFile);
  const full = domFingerprint(document, fingerprintOptions(profile));
  let clock = 0;
  const limited = domFingerprint(document, { ...fingerprintOptions(profile), budgetMs: 5, now: () => clock++ });
  assert.equal(limited.truncated, true);
  assert.ok(limited.nodes < full.nodes, `${limited.nodes} < ${full.nodes}`);
  assert.ok(limited.nodes > 0);
});

test("a very deep page still yields a fingerprint the host's 64-level JSON parser accepts", () => {
  let node = ["div", {}];
  for (let i = 0; i < 90; i++) node = ["div", {}, node];
  const document = documentFromSnapshot({ viewport: [800, 600], body: [node] });
  const fingerprint = domFingerprint(document, fingerprintOptions(profile));
  const depth = (value) => (Array.isArray(value) || (value && typeof value === "object")
    ? 1 + Math.max(0, ...Object.values(value).map(depth)) : 0);
  // The reply wraps the payload in about six objects (message, result, value, probe…).
  assert.ok(depth(fingerprint) + 6 <= 64, "depth " + depth(fingerprint));
  assert.equal(fingerprint.truncated, true);
});

test("conversation and project keys are masked in fingerprint values", () => {
  assert.equal(redactValue("local:019e6948-1937-7aa0-ac33-e6c99a694e03", "data-sidebar-archive-key"), "local:#36");
  assert.equal(redactValue("project:g-p-6a0b1fc03434819180f83473bd945023", "data-sidebar-project-container-id"), "project:g-p-#32");
  assert.equal(redactValue("project-row", "data-sidebar-project-drop-zone"), "project-row");
});

test("the DOM probe file keeps structure only: labels, ids, text, URLs and media sources are redacted", async () => {
  const { probeDom } = await import("../src/renderer/dom-probe.js");
  const { document } = loadDomSnapshot(fixtureFile);
  const secret = "019e6948-1937-7aa0-ac33-e6c99a694e03";
  const row = byFixtureId(document, "thread-second");
  row.setAttribute("data-thread-title", "Quarterly plan for the client");
  row.setAttribute("aria-label", "Search");
  row.children[0].append("Trip plan to Lisbon");
  byFixtureId(document, "sidebar").setAttribute("data-owner-path", "C:/Users/User/Documents/secret-project/notes.md");
  byFixtureId(document, "sidebar").setAttribute("id", "row-" + secret);
  const decoration = new FakeElement(document, "div", { "data-coskin-decoration": "", $rect: [0, 0, 10, 10] });
  const video = new FakeElement(document, "video", { $rect: [0, 0, 10, 10] });
  Object.assign(video, { currentSrc: "http://127.0.0.1:4100/media/" + secret + "?token=abcdef", videoWidth: 4, videoHeight: 4, paused: true });
  decoration.append(video);
  byFixtureId(document, "main").append(decoration);
  document.location = { href: "app://codex/index.html#/local/" + secret + "?q=Trip" };
  document.elementsFromPoint = () => [row, byFixtureId(document, "sidebar")];
  const saved = { getComputedStyle: globalThis.getComputedStyle, innerHeight: globalThis.innerHeight };
  globalThis.getComputedStyle = (el, pseudo) => document.defaultView.getComputedStyle(el, pseudo);
  globalThis.innerHeight = document.defaultView.innerHeight;
  try {
    const probe = probeDom(document, new CodexAdapter(document, "26.1209.22210"));
    const json = JSON.stringify(probe);
    for (const text of ["Quarterly", "Trip plan", "Lisbon", "secret-project", "notes.md", secret, "token=", "abcdef", "SApi", "Neuron"])
      assert.ok(!json.includes(text), text);
    assert.match(probe.url, /^app:\/\/codex\/index\.html#\d+$/);
    assert.equal(typeof probe.document, "string");
    // A known UI label inside a chat row is still private.
    assert.ok(!JSON.stringify(probe.mainStacks).includes('"aria-label":"Search"'));
    assert.equal(probe.media[0].src.includes("127.0.0.1"), true);
  } finally {
    Object.assign(globalThis, saved);
  }
});
