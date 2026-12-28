import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { build } from "esbuild";
import { workspaceBundle } from "./workspace-bundle.mjs";
import { FakeElement, byFixtureId, loadDomSnapshot } from "./dom-fixture.mjs";
import {
  appProfiles,
  buildProfileRegistry,
  selectAppProfile,
} from "../src/renderer/app-profiles.js";
import { Locator } from "../src/renderer/locator.js";
import { CodexAdapter } from "../src/renderer/adapter.js";
import {
  AppCompatibility,
  validateCompatibilityHotfix,
} from "../src/renderer/app-compatibility.js";
import { discoveryMutationOptions } from "../src/renderer/mutation-impact.js";
import { contentTopOf } from "../src/renderer/shell-geometry.js";

globalThis.Element ??= FakeElement;
const APP = "openai.codex.desktop";
const fixtureFile = path.join(
  process.cwd(),
  "profiles/fixtures/openai.codex.desktop/26.1209/dom.json",
);
const load = () => loadDomSnapshot(fixtureFile).document;
const id = (el) => el?.getAttribute("data-fixture-id") || el?.localName || null;
function discover(adapter) {
  const finish = adapter.paintDiscovery.beginPass();
  try {
    return adapter
      .discover()
      .map(({ target, el, item, context }) => [target, id(el), item, context]);
  } finally {
    finish();
  }
}
function stripAttribute(document, name) {
  for (const el of document.querySelectorAll(`[${name}]`)) el.removeAttribute(name);
}

// Captured from the pre-profile adapter (hard-coded selectors) on the same
// fixture: the profile-driven adapter must produce exactly this.
const golden = [
  ["app.background", "root", null, {}],
  ["main.surface", "main", null, {}],
  ["sidebar.surface", "sidebar", null, {}],
  ["navigation.home", "dest-home", null, {}],
  ["navigation.automations", "dest-automations", null, {}],
  ["navigation.plugins", "dest-customize", null, {}],
  ["navigation.search", "search", null, {}],
  ["navigation.new-thread", "new-chat", null, {}],
  ["composer.send", "send", null, {}],
  ["sidebar.thread-row", "thread-active", "local:01a0", { thread: "local:01a0", project: "proj-coskin" }],
  ["sidebar.thread-row", "thread-second", "local:01a1", { thread: "local:01a1", project: "proj-coskin" }],
  ["sidebar.thread-row", "chatgpt-row", "chatgpt:6a0b1fdb-8088", { thread: "chatgpt:6a0b1fdb-8088", project: null }],
  ["composer.surface", "composer-root", null, {}],
  ["summary.surface", "summary", null, {}],
];

test("bundled Codex profiles load, 26.1209 inherits 26.924 with updated sidebar hooks", () => {
  const [base, current] = appProfiles.get(APP);
  assert.equal(base.minAppVersion, "26.924");
  assert.equal(current.minAppVersion, "26.1209");
  assert.deepEqual(current.chain, ["26.924", "26.1209"]);
  assert.deepEqual(current.targets["main.surface"], base.targets["main.surface"]);
  assert.equal(base.targets["navigation.bar"].expect, "situational");
  assert.equal(current.targets["navigation.bar"].expect, "legacy");
  assert.equal(current.anchors["navigation.rail"].expect, "legacy");
  assert.ok(Object.isFrozen(current.targets["main.surface"].chain));
  // Destination targets are expanded from the template with their builtin id.
  assert.match(current.targets["navigation.code-review"].chain[0].selector, /builtin:pull-requests/);
  const adapter = new CodexAdapter({}, "26.1209.1");
  for (const target of adapter.supportedTargets)
    assert.ok(current.targets[target], "profile entry for " + target);
});

test("a profile applies to its version or newer; unknown newer Codex uses the latest profile", () => {
  const pick = (version) => {
    const { profile, reason } = selectAppProfile(APP, version);
    return [profile.minAppVersion, reason];
  };
  assert.deepEqual(pick("26.1209.1"), ["26.1209", "range"]);
  assert.deepEqual(pick("26.1209.40711"), ["26.1209", "range"]);
  assert.deepEqual(pick("26.1215.40"), ["26.1209", "newer-than-profiles"]);
  assert.deepEqual(pick("27.301.7"), ["26.1209", "newer-than-profiles"]);
  assert.deepEqual(pick("26.1013.4894"), ["26.924", "range"]);
  assert.deepEqual(pick("26.1"), ["26.924", "older-than-profiles"]);
  assert.deepEqual(pick("unknown"), ["26.1209", "unknown-version"]);
  const document = load();
  const adapter = new CodexAdapter(document, "27.301.7");
  assert.equal(adapter.profile.minAppVersion, "26.1209");
  assert.deepEqual(discover(adapter), golden);
  assert.equal(adapter.locatorHealth().profileReason, "newer-than-profiles");
});

test("inheritance merges objects, replaces arrays, removes with null and rejects unknown code hooks", () => {
  const base = {
    format: "coskin.app-profile",
    formatVersion: 1,
    appId: "example.app",
    minAppVersion: "1.0",
    labels: { "navigation.search": ["Search"] },
    targets: {
      "main.surface": { cardinality: "all", expect: "core", chain: [{ strategy: "data", selector: "[data-main]" }] },
      "sidebar.surface": { cardinality: "first", chain: [{ strategy: "aria", selector: "aside" }] },
    },
  };
  const child = {
    format: "coskin.app-profile",
    formatVersion: 1,
    appId: "example.app",
    minAppVersion: "2.0",
    extends: "1.0",
    targets: {
      "main.surface": { chain: [{ strategy: "data", selector: "[data-main-v2]" }, { strategy: "aria", selector: "main" }] },
      "sidebar.surface": null,
    },
  };
  const registry = buildProfileRegistry([child, base]);
  const resolved = selectAppProfile("example.app", "9.9", registry).profile;
  assert.equal(resolved.minAppVersion, "2.0");
  assert.equal(resolved.targets["main.surface"].expect, "core");
  assert.equal(resolved.targets["main.surface"].chain.length, 2);
  assert.equal(resolved.targets["sidebar.surface"], undefined);
  assert.equal(selectAppProfile("example.app", "1.5", registry).profile.targets["sidebar.surface"].cardinality, "first");
  const broken = (mutate) => {
    const copy = JSON.parse(JSON.stringify(child));
    mutate(copy);
    return () => buildProfileRegistry([base, copy]);
  };
  assert.throws(broken((p) => (p.targets["main.surface"].chain[0] = { strategy: "data", heuristic: "evalScript" })));
  assert.throws(broken((p) => (p.targets["main.surface"].chain[0] = { strategy: "guess", selector: "main" })));
  assert.throws(broken((p) => (p.targets["main.surface"].chain[0] = { strategy: "data", selector: "main", script: "x" })));
  assert.throws(broken((p) => (p.extends = "0.5")));
  assert.throws(broken((p) => (p.minAppVersion = "0.9")));
  assert.throws(broken((p) => (p.targets["main.surface"].filter = ["anything"])));
});

test("every core and fixture-present target resolves on the 26.1209 snapshot through its primary hook", () => {
  const document = load();
  const adapter = new CodexAdapter(document, "26.1209.1");
  assert.deepEqual(discover(adapter), golden);
  const health = adapter.locatorHealth();
  assert.equal(health.profile, "openai.codex.desktop@26.1209");
  assert.deepEqual(health.summary.missing, []);
  assert.deepEqual(health.summary.ambiguous, []);
  assert.deepEqual(health.summary.fallback, []);
  assert.equal(health.summary.core, health.summary.coreFound);
  for (const [name, strategy] of [
    ["app.background", "data"],
    ["main.surface", "data"],
    ["sidebar.surface", "data"],
    ["navigation.search", "aria"],
    ["navigation.new-thread", "aria"],
    ["composer.surface", "data"],
    ["composer.send", "aria"],
    ["sidebar.thread-row", "data"],
  ]) {
    assert.equal(health.targets[name].status, "found", name);
    assert.equal(health.targets[name].strategy, strategy, name);
    assert.equal(health.targets[name].tier, 0, name);
  }
  assert.equal(health.targets["sidebar.thread-row"].count, 3);
  assert.equal(health.targets["navigation.bar"].expect, "legacy");
  assert.equal(health.targets["navigation.bar"].status, "missing");
  assert.equal(health.targets["dialog.surface"].status, "missing");
  assert.equal(health.anchors["sidebar.entry-anchor"].status, "found");
  assert.equal(health.anchors["workspace.row"].status, "found");
  assert.deepEqual(adapter.context(), { thread: "local:01a0", project: "proj-coskin" });
  const anchor = adapter.pageAnchor();
  assert.deepEqual([id(anchor.rail), id(anchor.workspace)], ["sidebar-column", "workspace"]);
  assert.equal(adapter.contentTop(), 40);
  assert.equal(contentTopOf(document), 40);
  const entry = document.createElement("button");
  entry.dataset.coskinUi = "";
  const finish = adapter.paintDiscovery.beginPass();
  assert.equal(adapter.entry(entry), true);
  finish();
  assert.equal(entry.parentElement, byFixtureId(document, "header-buttons"));
  assert.equal(entry.parentElement.children.indexOf(entry), 2);
  assert.equal(entry.className, "icon-button size-7");
  assert.equal(adapter.state(byFixtureId(document, "thread-active")).selected, true);
  assert.equal(adapter.state(byFixtureId(document, "thread-second")).selected, false);
});

test("hover previews and pointer context still come from the thread-row profile entry", () => {
  const document = load();
  const adapter = new CodexAdapter(document, "26.1209.1");
  const row = byFixtureId(document, "thread-second");
  adapter.pointer(row.children[0]);
  assert.deepEqual(adapter.hoveredThread.context, { thread: "local:01a1", project: "proj-coskin" });
  const card = new FakeElement(document, "div", { role: "tooltip", "data-side": "right", $rect: [260, 280, 300, 200] });
  document.body.append(card);
  const preview = discover(adapter).find(([target]) => target === "sidebar.thread-preview");
  assert.deepEqual(preview, ["sidebar.thread-preview", "div", "local:01a1", { thread: "local:01a1", project: "proj-coskin" }]);
  adapter.pointer(card);
  assert.ok(adapter.hoveredThread);
  adapter.pointer(byFixtureId(document, "main"));
  assert.equal(adapter.hoveredThread, null);
});

test("the page sidebar marker identifies the 26.1215 navigation pane without overriding floating panels", () => {
  const document = load();
  const sidebar = byFixtureId(document, "sidebar");
  sidebar.parentElement.setAttribute("data-app-shell-page-sidebar", "true");
  stripAttribute(document, "data-app-shell-left-panel-appearance");
  const resolve = () => new CodexAdapter(document, "26.1215.41732").locator.resolve("sidebar.surface");
  assert.equal(resolve().strategy, "data");
  assert.equal(resolve().fallback, false);
  sidebar.setAttribute("data-app-shell-left-panel-appearance", "floating");
  assert.equal(resolve().status, "missing");
});

test("a renamed sidebar marker falls back to the aside holding the navigation list", () => {
  const document = load();
  stripAttribute(document, "data-app-shell-left-panel-appearance");
  const adapter = new CodexAdapter(document, "26.1209.1");
  const sidebar = discover(adapter).find(([target]) => target === "sidebar.surface");
  assert.deepEqual(sidebar, ["sidebar.surface", "sidebar", null, {}]);
  const health = adapter.locatorHealth().targets["sidebar.surface"];
  assert.equal(health.strategy, "structure");
  assert.equal(health.fallback, true);
  assert.deepEqual(adapter.locatorHealth().summary.fallback, ["sidebar.surface"]);
});

test("fallbacks never run while the primary vocabulary is still in the page", () => {
  const document = load();
  // A non-default sidebar appearance is deliberately not themed today.
  byFixtureId(document, "sidebar").setAttribute("data-app-shell-left-panel-appearance", "floating");
  const adapter = new CodexAdapter(document, "26.1209.1");
  assert.equal(discover(adapter).some(([target]) => target === "sidebar.surface"), false);
  assert.equal(adapter.locatorHealth().targets["sidebar.surface"].status, "missing");
  assert.deepEqual(adapter.locatorHealth().summary.missing, ["sidebar.surface"]);
});

test("a changed main marker still resolves through a workspace chat, never a dialog or an unrelated main", () => {
  const document = load();
  const main = byFixtureId(document, "main");
  for (const name of ["data-app-shell-main-surface", "data-app-shell-focus-area"]) stripAttribute(document, name);
  main.append(new FakeElement(document, "div", { role: "dialog", $rect: [0, 0, 0, 0] }));
  main.append(new FakeElement(document, "aside", {}));
  const workspace = byFixtureId(document, "workspace");
  const decoy = new FakeElement(document, "main", { $rect: [0, 0, 800, 600] });
  workspace.append(decoy);
  const dialog = new FakeElement(document, "div", { role: "dialog" });
  dialog.append(main.cloneNode(true));
  workspace.append(dialog);
  const side = new FakeElement(document, "aside", {});
  side.append(main.cloneNode(true));
  workspace.append(side);
  const adapter = new CodexAdapter(document, "26.1218.51550");
  const result = adapter.locator.resolve("main.surface");
  assert.equal(result.elements.length, 1);
  assert.equal(result.elements[0] === main, true);
  assert.equal(result.strategy, "structure");
  assert.equal(result.fallback, true);
  workspace.setAttribute("data-app-shell-focus-area", "main");
  assert.equal(adapter.locator.resolve("main.surface").elements[0] === main, true);
  workspace.setAttribute("data-app-shell-focus-area", "right-panel");
  assert.equal(adapter.locator.resolve("main.surface").status, "missing");
  workspace.removeAttribute("data-app-shell-focus-area");
  main.rect = [0, 0, 0, 0];
  assert.equal(adapter.locator.resolve("main.surface").status, "missing");
});

test("main surface falls back to the ARIA landmark, then to a hash-tolerant class prefix", () => {
  const document = load();
  for (const name of [
    "data-app-shell-main-surface",
    "data-app-shell-focus-area",
    "data-app-shell-workspace-row",
  ])
    stripAttribute(document, name);
  const main = byFixtureId(document, "main");
  let adapter = new CodexAdapter(document, "26.1209.1");
  assert.deepEqual(
    discover(adapter).filter(([target]) => target === "main.surface"),
    [["main.surface", "main", null, {}]],
  );
  assert.equal(adapter.locatorHealth().targets["main.surface"].strategy, "aria");
  // Codex rewrites the landmark too; only a CSS-module class with a new hash remains.
  for (const el of document.querySelectorAll("main")) {
    el.localName = "div";
    el.tagName = "DIV";
  }
  main.setAttribute("class", "_WorkspaceContent_x7k2p_9 flex");
  const decoy = new FakeElement(document, "div", { class: "_WorkspaceContentPanel_ab12_1 x_WorkspaceContent_", $rect: [0, 0, 400, 400] });
  byFixtureId(document, "workspace").append(decoy);
  adapter = new CodexAdapter(document, "26.1209.1");
  assert.deepEqual(
    discover(adapter).filter(([target]) => target === "main.surface"),
    [["main.surface", "main", null, {}]],
  );
  const health = adapter.locatorHealth().targets["main.surface"];
  assert.equal(health.strategy, "class");
  assert.equal(health.tier, 2);
});

test("composer falls back from data markers to the textbox's form, then to the editor's container", () => {
  const document = load();
  for (const name of ["data-composer-surface-variant", "data-composer-layout", "data-codex-composer"])
    stripAttribute(document, name);
  let adapter = new CodexAdapter(document, "26.1209.1");
  let composer = adapter.locator.resolve("composer.surface");
  assert.equal(id(composer.elements[0]), "composer-root");
  assert.equal(composer.strategy, "aria");
  // Without the form and the composer root, the nearest container holding the
  // editor and its buttons is the composer surface itself.
  const form = byFixtureId(document, "composer-form");
  const surface = byFixtureId(document, "composer-surface");
  form.parentElement.append(surface);
  form.remove();
  stripAttribute(document, "data-codex-composer-root");
  adapter = new CodexAdapter(document, "26.1209.1");
  composer = adapter.locator.resolve("composer.surface");
  assert.equal(id(composer.elements[0]), "composer-surface");
  assert.equal(composer.strategy, "structure");
});

test("an unknown search label keeps the entry in the header icon row and reports the structural match", () => {
  const document = load();
  byFixtureId(document, "search").setAttribute("aria-label", "Rechercher");
  const adapter = new CodexAdapter(document, "26.1209.1");
  assert.equal(discover(adapter).some(([target]) => target === "navigation.search"), false);
  const entry = document.createElement("button");
  entry.dataset.coskinUi = "";
  const finish = adapter.paintDiscovery.beginPass();
  assert.equal(adapter.entry(entry), true);
  finish();
  assert.equal(entry.parentElement, byFixtureId(document, "header-buttons"));
  const health = adapter.locatorHealth();
  assert.equal(health.anchors["sidebar.entry-anchor"].strategy, "structure");
  assert.equal(health.anchors["sidebar.entry-anchor"].fallback, true);
  assert.equal(health.targets["navigation.search"].status, "missing");
});

test("two visible composers are reported as ambiguous and neither is painted", () => {
  const document = load();
  const second = byFixtureId(document, "composer-root").cloneNode(true);
  second.setAttribute("data-fixture-id", "composer-root-2");
  byFixtureId(document, "summary").append(second);
  const adapter = new CodexAdapter(document, "26.1209.1");
  assert.equal(discover(adapter).some(([target]) => target === "composer.surface"), false);
  const health = adapter.locatorHealth();
  assert.equal(health.targets["composer.surface"].status, "ambiguous");
  assert.equal(health.targets["composer.surface"].count, 2);
  assert.ok(health.summary.ambiguous.includes("composer.surface"));
});

test("health history records when a core target disappears", () => {
  const document = load();
  const adapter = new CodexAdapter(document, "26.1209.1");
  discover(adapter);
  const first = adapter.locatorHealth();
  assert.equal(first.history.length, 1);
  assert.deepEqual(first.history[0].missing, []);
  discover(adapter);
  assert.equal(adapter.locatorHealth().revision, first.revision);
  byFixtureId(document, "sidebar").remove();
  discover(adapter);
  const second = adapter.locatorHealth();
  assert.equal(second.revision, first.revision + 1);
  assert.deepEqual(second.history.at(-1).missing, ["sidebar.surface"]);
  assert.ok(second.history.length <= 16);
});

const hotfix = (targets) => ({
  format: "coskin.app-compatibility",
  formatVersion: 1,
  id: "codex-26.1209-targets",
  appId: APP,
  minAppVersion: "26.1209",
  maxAppVersion: "26.1209.65535.65535",
  targets,
});

test("a signed hotfix can add marker locators to a target's chain right after the primary hooks", () => {
  const document = load();
  byFixtureId(document, "search").setAttribute("aria-label", "Find");
  const adapter = new CodexAdapter(document, "26.1209.1", hotfix({ "navigation.search": [{ label: "Find" }] }));
  assert.ok(discover(adapter).some(([target, el]) => target === "navigation.search" && el === "search"));
  const health = adapter.locatorHealth();
  assert.equal(health.hotfix, "codex-26.1209-targets");
  assert.deepEqual(
    [health.targets["navigation.search"].strategy, health.targets["navigation.search"].source, health.targets["navigation.search"].tier],
    ["aria", "hotfix", 1],
  );
  // A hotfix that does not cover this version leaves the chain untouched.
  const other = new CodexAdapter(load(), "26.1013.1", hotfix({ "navigation.search": [{ label: "Find" }] }));
  assert.equal(other.compatibility.applicable, false);
  assert.equal(other.locator.tiers("navigation.search").length, 1);
});

test("hotfix class-prefix and attribute locators survive hash changes and join mutation observation", () => {
  const document = load();
  stripAttribute(document, "data-app-shell-left-panel-appearance");
  stripAttribute(document, "data-sidebar-nav-list");
  const policy = hotfix({
    "sidebar.surface": [{ tag: "aside", classPrefix: "_Sidebar_" }],
    "main.surface": [{ tag: "main", attribute: "data-main-pane", value: "chat" }],
  });
  const adapter = new CodexAdapter(document, "26.1209.1", policy);
  const sidebar = adapter.locator.resolve("sidebar.surface");
  assert.equal(id(sidebar.elements[0]), "sidebar");
  assert.deepEqual([sidebar.strategy, sidebar.source], ["class", "hotfix"]);
  assert.ok(discoveryMutationOptions(adapter.compatibility.profile).attributeFilter.includes("data-main-pane"));
});

test("hotfix target locators are markers only and are validated", () => {
  assert.ok(validateCompatibilityHotfix(hotfix({ "composer.surface": [{ role: "textbox" }] })));
  for (const targets of [
    { "page.script": [{ attribute: "data-x" }] },
    { "main.surface": [{ tag: "script", attribute: "data-x" }] },
    { "main.surface": [{ attribute: "data-x", classToken: "y" }] },
    { "main.surface": [{ classPrefix: "_A_", value: "x" }] },
    { "main.surface": [{ classPrefix: 'x"] body' }] },
    { "main.surface": [{ attribute: "onclick" }] },
    { "main.surface": [{ role: "presentation" }] },
    { "navigation.search": [{ label: "x".repeat(65) }] },
    { "navigation.search": [{ label: "a\u0000b" }] },
    { "main.surface": [] },
    { "main.surface": Array(9).fill({ attribute: "data-x" }) },
    { "main.surface": [{ selector: "main" }] },
  ])
    assert.throws(() => validateCompatibilityHotfix(hotfix(targets)), JSON.stringify(targets));
  const policy = new AppCompatibility("26.1209.1");
  const previous = policy.profile;
  assert.throws(() => policy.update(hotfix({ "main.surface": [{ selector: "main" }] })));
  assert.equal(policy.profile, previous);
  assert.equal(policy.diagnostics().profile, "openai.codex.desktop@26.1209");
});

test("the locator reports unsupported names and works on documents without querySelector", () => {
  const [, profile] = appProfiles.get(APP);
  const locator = new Locator({ querySelectorAll: () => [] }, profile);
  assert.equal(locator.resolve("toolbar.button").status, "unsupported");
  assert.equal(locator.resolve("sidebar.surface").status, "missing");
  assert.equal(locator.health().targets["main.surface"].status, "unresolved");
});

const compiled = await build({
  stdin: { contents: 'export {Controller} from "./src/renderer/controller.js"', resolveDir: process.cwd() },
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
  plugins: [workspaceBundle()],
});
const { Controller } = await import(
  "data:text/javascript;base64," + Buffer.from(compiled.outputFiles[0].text).toString("base64")
);

function recoveryFixture(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const document = load();
  const controller = Object.create(Controller.prototype);
  const adapter = controller.adapter = new CodexAdapter(document, "26.1218.51550");
  const paint = () => { discover(adapter); controller.watchMissing(); };
  controller.schedule = t.mock.fn(paint);
  paint();
  controller.locatorHealth();
  const hide = id => {
    const el = byFixtureId(document, id), bounds = el.rect;
    el.rect = [0, 0, 0, 0];
    paint();
    return () => { el.rect = bounds; };
  };
  return { controller, adapter, hide, document };
}

test("a second inactive chat is tracked without disturbing the visible chat", () => {
  const document = load(), pane = byFixtureId(document, "cached-main");
  const adapter = new CodexAdapter(document, "26.1218.51550");
  assert.equal(discover(adapter).filter(([key]) => key === "main.surface").length, 1);
  assert.ok(adapter.locator.inactiveMains.has(pane));
  assert.equal(adapter.locator.missingCore.size, 0);
  pane.rect = [600, 0, 600, 700];
  assert.equal(discover(adapter).filter(([key]) => key === "main.surface").length, 2);
  assert.equal(adapter.locator.inactiveMains.size, 0);
});

test("the library covers only main, then resumes discovery on close even when it is still hidden", (t) => {
  const { controller, adapter, hide, document } = recoveryFixture(t);
  stripAttribute(document, "data-app-shell-workspace-row");
  stripAttribute(document, "data-app-shell-workspace");
  const { workspace } = adapter.pageAnchor();
  const restore = hide("main");
  adapter.setPageWorkspace(workspace);
  const covered = controller.locatorHealth();
  assert.equal(covered.pageOpen, true);
  assert.equal(covered.targets["main.surface"].status, "covered");
  assert.equal(covered.summary.coreFound, 5);
  assert.equal(covered.anchors["workspace.row"].strategy, "structure");
  assert.equal(covered.summary.core, 5);
  assert.equal(controller.recoveryTimer, undefined);
  t.mock.timers.tick(90000);
  assert.equal(controller.schedule.mock.callCount(), 0);
  const show = hide("workspace");
  assert.deepEqual(controller.locatorHealth().summary.missing, ["workspace.row"]);
  show();
  adapter.setPageWorkspace(null);
  // With the cover gone and no row markers, the still-hidden chat is
  // required for the structural row match again.
  assert.deepEqual(controller.locatorHealth().summary.missing, ["main.surface", "workspace.row"]);
  restore();
  t.mock.timers.tick(250);
  assert.equal(controller.locatorHealth().summary.coreFound, 6);
});

test("a new main loss starts at 250ms even when an anchor is on its longest retry", (t) => {
  const { controller, document, hide } = recoveryFixture(t);
  const nav = document.querySelector("aside nav");
  nav.remove();
  assert.ok(controller.locatorHealth().summary.missing.includes("sidebar.nav"));
  for (const ms of [250, 500, 1000, 2000, 3000, 3000, 5000, 10000, 15000, 15000]) t.mock.timers.tick(ms);
  const restore = hide("main");
  restore();
  t.mock.timers.tick(250);
  assert.equal(controller.schedule.mock.callCount(), 1);
  assert.ok(controller.locatorHealth().summary.missing.includes("sidebar.nav"));
  controller.stopRecovery();
});

test("a health read after 9.8s rechecks main and queues one paint before warning", (t) => {
  const { controller, hide } = recoveryFixture(t);
  const restore = hide("main");
  for (const ms of [250, 500, 1000, 2000, 3000, 3000, 50]) t.mock.timers.tick(ms);
  const first = controller.locatorHealth();
  assert.deepEqual(first.summary.missing, ["main.surface"]);
  restore();
  assert.equal(controller.locatorHealth().summary.coreFound, 6);
  t.mock.timers.tick(60000);
  assert.equal(controller.schedule.mock.callCount(), 1);
  hide("main");
  assert.notEqual(controller.locatorHealth().losses["main.surface"], first.losses["main.surface"]);
  controller.stopRecovery();
});

test("an anchor found by health before the timer still schedules its paint", (t) => {
  const { controller, hide } = recoveryFixture(t);
  const restore = hide("workspace");
  assert.ok(controller.locatorHealth().summary.missing.includes("workspace.row"));
  restore();
  assert.equal(controller.locatorHealth().summary.coreFound, 6);
  t.mock.timers.tick(60000);
  assert.equal(controller.schedule.mock.callCount(), 1);
});

test("after a zero-sized main returns without a mutation only the missing hook is retried", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const document = load();
  const main = byFixtureId(document, "main");
  const bounds = main.rect;
  const controller = Object.create(Controller.prototype);
  const adapter = controller.adapter = new CodexAdapter(document, "26.1218.51550");
  discover(adapter);
  let renders = 0;
  controller.schedule = () => { renders++; discover(adapter); controller.watchMissing(); };
  const resolve = t.mock.method(adapter.locator, "resolve");
  controller.watchMissing();
  t.mock.timers.tick(60000);
  assert.equal(resolve.mock.callCount(), 0);
  main.rect = [0, 0, 0, 0];
  discover(adapter);
  assert.deepEqual(adapter.locatorHealth().summary.missing, ["main.surface"]);
  resolve.mock.resetCalls();
  controller.watchMissing();
  controller.watchMissing();
  t.mock.timers.tick(250);
  assert.deepEqual(resolve.mock.calls.map(c => c.arguments[0]), ["main.surface"]);
  assert.equal(renders, 0);
  main.rect = bounds;
  t.mock.timers.tick(499);
  assert.equal(renders, 0);
  t.mock.timers.tick(1);
  assert.equal(renders, 1);
  assert.deepEqual(adapter.locatorHealth().summary.missing, []);
  resolve.mock.resetCalls();
  t.mock.timers.tick(60000);
  assert.equal(resolve.mock.callCount(), 0);
  main.rect = [0, 0, 0, 0];
  discover(adapter);
  controller.watchMissing();
  controller.suspended = true;
  main.rect = bounds;
  t.mock.timers.tick(10000);
  assert.equal(renders, 1);
  controller.suspended = false;
  controller.watchMissing();
  controller.disposed = true;
  t.mock.timers.tick(10000);
  assert.equal(renders, 1);
});

test("the 8.2 second main transition recovers before confirmation, with no polling of healthy hooks", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const document = load();
  const main = byFixtureId(document, "main"), bounds = main.rect;
  const controller = Object.create(Controller.prototype);
  const adapter = controller.adapter = new CodexAdapter(document, "26.1218.51550");
  main.rect = [0, 0, 0, 0];
  discover(adapter);
  controller.schedule = () => { discover(adapter); controller.watchMissing(); };
  controller.watchMissing();
  for (const ms of [250, 500, 1000, 2000, 3000, 1461]) t.mock.timers.tick(ms);
  assert.deepEqual(adapter.locatorHealth().summary.missing, ["main.surface"]);
  main.rect = bounds;
  t.mock.timers.tick(1539);
  assert.equal(adapter.locatorHealth().summary.coreFound, 6);
  assert.equal(controller.recoveryTimer, undefined);
});

test("the controller exposes the locator health report in compatibility diagnostics", () => {
  const document = load();
  const controller = Object.create(Controller.prototype);
  controller.adapter = new CodexAdapter(document, "26.1209.1");
  discover(controller.adapter);
  const diagnostics = controller.compatibilityDiagnostics();
  assert.equal(diagnostics.policy.profile, "openai.codex.desktop@26.1209");
  assert.equal(diagnostics.locator.targets["main.surface"].status, "found");
  assert.deepEqual(controller.locatorHealth().summary.missing, []);
  controller.suspended = true;
  assert.equal(controller.locatorHealth(), null);
  controller.suspended = false;
  // Hosts and tests that stub the adapter still get a report shape.
  controller.adapter = { compatibility: new AppCompatibility("26.1209.1"), paintDiscovery: {} };
  assert.equal(controller.compatibilityDiagnostics().locator, null);
});
