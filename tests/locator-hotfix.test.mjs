import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { FakeElement, byFixtureId, loadDomSnapshot } from "./dom-fixture.mjs";
import { appProfiles } from "../src/renderer/app-profiles.js";
import { CodexAdapter } from "../src/renderer/adapter.js";
import { AppCompatibility, knownTargets, validateCompatibilityHotfix } from "../src/renderer/app-compatibility.js";
import { discoveryMutationOptions, mutationNeedsDiscovery } from "../src/renderer/mutation-impact.js";
import { loadAppTargets } from "../scripts/gen-protocol.mjs";

globalThis.Element ??= FakeElement;
const APP = "openai.codex.desktop";
const fixtures = path.join(process.cwd(), "profiles/fixtures", APP);
const hand = () => loadDomSnapshot(path.join(fixtures, "26.1209/dom.json")).document;
const captured = () => loadDomSnapshot(path.join(fixtures, "26.1209.22210/dom.json")).document;
const id = (el) => el?.getAttribute("data-fixture-id") || el?.localName || null;
const strip = (document, name) => {
  for (const el of document.querySelectorAll(`[${name}]`)) el.removeAttribute(name);
};
const discover = (adapter) => {
  const finish = adapter.paintDiscovery.beginPass();
  try {
    return adapter.discover().map(({ target, el, item, context }) => [target, id(el), item, context]);
  } finally {
    finish();
  }
};
const policy = (targets, range = ["26.1209", "26.1209.65535.65535"]) => ({
  format: "coskin.app-compatibility",
  formatVersion: 1,
  id: "codex-targets-test",
  appId: APP,
  minAppVersion: range[0],
  maxAppVersion: range[1],
  targets,
});
const cases = JSON.parse(fs.readFileSync(path.join(process.cwd(), "tests/fixtures/compatibility-targets.json"), "utf8"));

test("hotfix target entries are checked against the generated table shared with the host", () => {
  assert.deepEqual(JSON.parse(JSON.stringify(knownTargets)), loadAppTargets()[APP].targets);
  for (const profile of appProfiles.get(APP))
    for (const spec of [...Object.values(profile.targets), ...Object.values(profile.anchors)])
      for (const tier of spec.chain)
        for (const step of Array.isArray(tier) ? tier : [tier]) assert.ok(step.id, "every bundled step has an id");
  for (const targets of cases.valid) assert.ok(validateCompatibilityHotfix(policy(targets)), JSON.stringify(targets));
  for (const targets of cases.invalid)
    assert.throws(() => validateCompatibilityHotfix(policy(targets)), JSON.stringify(targets));
});

test("the workspace row survives a renamed marker on the captured 26.1209 page and stays unique", () => {
  for (const load of [captured, hand]) {
    const reference = new CodexAdapter(load(), "26.1209.22210").pageAnchor();
    let document = load();
    strip(document, "data-app-shell-workspace-row");
    let adapter = new CodexAdapter(document, "26.1209.22210");
    let anchor = adapter.pageAnchor();
    assert.ok(anchor, "anchor after the row marker is renamed");
    assert.equal(anchor.workspace.getBoundingClientRect().width, reference.workspace.getBoundingClientRect().width);
    assert.equal(anchor.rail.getAttribute("class"), reference.rail.getAttribute("class"));
    // Without any workspace marker: the element holding both the sidebar and the main surface.
    document = load();
    strip(document, "data-app-shell-workspace-row");
    strip(document, "data-app-shell-workspace");
    adapter = new CodexAdapter(document, "26.1209.22210");
    anchor = adapter.pageAnchor();
    assert.ok(anchor, "structural anchor");
    const health = adapter.locatorHealth().anchors["workspace.row"];
    assert.deepEqual([health.status, health.strategy, health.fallback], ["found", "structure", true]);
    assert.ok(anchor.workspace.contains(adapter.locator.first("main.surface")));
    assert.ok(anchor.workspace.contains(anchor.rail));
    assert.notEqual(anchor.workspace, document.querySelector("#root"));
    assert.equal(anchor.rail.getAttribute("class"), reference.rail.getAttribute("class"));
  }
  // Two visible rows: ambiguous, so the library does not open over the wrong one.
  const document = hand();
  const second = new FakeElement(document, "div", { "data-app-shell-workspace-row": "true", $rect: [0, 0, 400, 400] });
  document.body.append(second);
  const adapter = new CodexAdapter(document, "26.1209.1");
  assert.equal(adapter.pageAnchor(), null);
  assert.equal(adapter.locatorHealth().anchors["workspace.row"].status, "ambiguous");
});

test("a fallback guard looks at the candidate, not at an old marker elsewhere in the page", () => {
  const document = hand();
  strip(document, "data-app-shell-left-panel-appearance");
  // A cached, hidden panel still carries the old marker.
  document.body.append(new FakeElement(document, "div", { "data-app-shell-left-panel-appearance": "default", hidden: "" }));
  const adapter = new CodexAdapter(document, "26.1209.1");
  assert.deepEqual(discover(adapter).find(([target]) => target === "sidebar.surface"), ["sidebar.surface", "sidebar", null, {}]);
  assert.equal(adapter.locatorHealth().targets["sidebar.surface"].strategy, "structure");
});

test("unverified Codex versions run only high-confidence profile steps until a hotfix verifies them", () => {
  const prepare = () => {
    const document = hand();
    for (const name of ["data-app-shell-main-surface", "data-app-shell-focus-area", "data-app-shell-workspace-row"]) strip(document, name);
    for (const el of document.querySelectorAll("main")) {
      el.localName = "div";
      el.tagName = "DIV";
    }
    byFixtureId(document, "main").setAttribute("class", "_WorkspaceContent_x7k2p_9 flex");
    return document;
  };
  const verified = new CodexAdapter(prepare(), "26.1209.1");
  assert.equal(verified.locator.resolve("main.surface").strategy, "class");
  const future = new CodexAdapter(prepare(), "27.301.7");
  assert.equal(future.compatibility.verified, false);
  assert.equal(future.locator.resolve("main.surface").status, "missing");
  discover(future);
  const health = future.locatorHealth();
  assert.equal(health.summary.verified, false);
  assert.equal(health.targets["navigation.bar"].status, "disabled");
  assert.ok(health.summary.disabled.includes("navigation.bar"));
  // High-confidence hooks keep working: the unchanged page resolves as before.
  assert.deepEqual(
    discover(new CodexAdapter(hand(), "27.301.7")).map(([target, el]) => [target, el]),
    discover(new CodexAdapter(hand(), "26.1209.1")).map(([target, el]) => [target, el]),
  );
  const trusted = new CodexAdapter(prepare(), "27.301.7", policy({ "main.surface": { verified: true } }, ["27.301", "27.301.65535.65535"]));
  assert.equal(trusted.locator.resolve("main.surface").strategy, "class");
});

test("a signed hotfix outranks, disables or replaces a wrong base candidate and fixes its count", () => {
  // Codex reuses the base marker on a second panel: the base step is ambiguous.
  const reuse = () => {
    const document = hand();
    const panel = new FakeElement(document, "div", { "data-summary-panel-variant": "summary", "data-panel-kind": "notes", $rect: [900, 40, 300, 400] });
    byFixtureId(document, "workspace").append(panel);
    byFixtureId(document, "summary").setAttribute("data-panel-kind", "summary");
    return document;
  };
  const marker = [{ attribute: "data-panel-kind", value: "summary" }];
  let adapter = new CodexAdapter(reuse(), "26.1209.1", policy({ "summary.surface": marker }));
  // An extra tier after the base one never runs while the base step matches.
  assert.equal(adapter.locator.resolve("summary.surface").elements.length, 2);
  adapter = new CodexAdapter(reuse(), "26.1209.1", policy({ "summary.surface": { markers: marker, position: "first", cardinality: "unique" } }));
  let found = adapter.locator.resolve("summary.surface");
  assert.deepEqual([found.status, id(found.elements[0]), found.source, found.tier], ["found", "summary", "hotfix", 0]);
  adapter = new CodexAdapter(reuse(), "26.1209.1", policy({ "summary.surface": { markers: marker, disable: ["summary-marker"] } }));
  found = adapter.locator.resolve("summary.surface");
  assert.deepEqual([found.status, id(found.elements[0])], ["found", "summary"]);
  adapter = new CodexAdapter(reuse(), "26.1209.1", policy({ "summary.surface": { position: "only" } }));
  assert.equal(adapter.locator.resolve("summary.surface").status, "missing");
  // A per-target range rolls the change back for other builds of the same line.
  adapter = new CodexAdapter(reuse(), "26.1209.1", policy({ "summary.surface": { markers: marker, position: "first", cardinality: "unique", minAppVersion: "26.1209.30000" } }));
  assert.equal(adapter.locator.resolve("summary.surface").elements.length, 2);
  assert.deepEqual(adapter.compatibility.profile.targets, {});
  // Reordering base tiers: the landmark before the marker.
  adapter = new CodexAdapter(hand(), "26.1209.1", policy({ "main.surface": { order: ["landmark"] } }));
  assert.equal(adapter.locator.tiers("main.surface")[0][0].id, "landmark");
});

test("item and context rules are replaceable so renamed id attributes keep per-project themes", () => {
  const rename = () => {
    const document = hand();
    for (const el of document.querySelectorAll("[data-app-action-sidebar-thread-id]")) {
      el.setAttribute("data-thread-key", el.getAttribute("data-app-action-sidebar-thread-id"));
      el.removeAttribute("data-app-action-sidebar-thread-id");
    }
    for (const el of document.querySelectorAll("[data-app-action-sidebar-project-list-id]")) {
      el.setAttribute("data-project-key", el.getAttribute("data-app-action-sidebar-project-list-id"));
      el.removeAttribute("data-app-action-sidebar-project-list-id");
    }
    return document;
  };
  const rows = (adapter) => discover(adapter).filter(([target]) => target === "sidebar.thread-row");
  assert.deepEqual(rows(new CodexAdapter(rename(), "26.1209.1")).map(([, el]) => el), ["chatgpt-row"]);
  const fix = policy({
    "sidebar.thread-row": {
      item: [{ attribute: "data-thread-key" }, { attribute: "data-sidebar-archive-chatgpt-id", prefix: "chatgpt:", maxLength: 512 }],
      context: { thread: "item", project: { closest: { attribute: "data-project-key" }, attribute: "data-project-key" } },
    },
  });
  const document = rename();
  const adapter = new CodexAdapter(document, "26.1209.1", fix);
  assert.deepEqual(rows(adapter).slice(0, 2), [
    ["sidebar.thread-row", "thread-active", "local:01a0", { thread: "local:01a0", project: "proj-coskin" }],
    ["sidebar.thread-row", "thread-second", "local:01a1", { thread: "local:01a1", project: "proj-coskin" }],
  ]);
  adapter.pointer(byFixtureId(document, "thread-second").children[0]);
  assert.deepEqual(adapter.hoveredThread.context, { thread: "local:01a1", project: "proj-coskin" });
});

test("a stored policy is range-checked before its details, and a bad one is set aside instead of stopping the renderer", () => {
  const unknownTarget = policy({ "future.panel": [{ role: "main" }] });
  // Applies to this version but names a target this renderer does not know.
  const adapter = new CodexAdapter(hand(), "26.1209.1", unknownTarget);
  const diagnostics = adapter.compatibility.diagnostics();
  assert.deepEqual([diagnostics.applicable, diagnostics.hotfix, diagnostics.rejected?.id], [false, null, "codex-targets-test"]);
  assert.match(diagnostics.rejected.error, /future\.panel/);
  assert.deepEqual(discover(adapter), discover(new CodexAdapter(hand(), "26.1209.1")));
  assert.deepEqual(adapter.locatorHealth().summary.missing, []);
  // For another Codex line the details are not even read.
  const other = new AppCompatibility("26.1013.1", unknownTarget);
  assert.deepEqual([other.applicable, other.rejected, other.hotfix.id], [false, null, "codex-targets-test"]);
  // An explicit update still reports the error and keeps the working policy.
  const live = new AppCompatibility("26.1209.1");
  const before = live.profile;
  assert.throws(() => live.update(unknownTarget));
  assert.equal(live.profile, before);
});

test("observation covers every attribute the profile matches on, names only where a step reads them", () => {
  const adapter = new CodexAdapter(hand(), "26.1209.1", policy({ "sidebar.thread-row": { item: [{ attribute: "data-thread-key" }] } }));
  const profile = adapter.compatibility.profile;
  const filter = discoveryMutationOptions(profile).attributeFilter;
  for (const name of ["aria-label", "title", "contenteditable", "id", "data-app-shell-workspace", "data-sidebar-nav-list", "data-app-action-sidebar-thread-row", "data-thread-key"])
    assert.ok(filter.includes(name), name);
  assert.ok(!filter.some((name) => name.startsWith("data-coskin-")));
  const record = (target, attributeName) => [{ type: "attributes", attributeName, target, addedNodes: [], removedNodes: [] }];
  const document = hand();
  const search = byFixtureId(document, "search");
  const tooltip = new FakeElement(document, "span", { title: "x" });
  byFixtureId(document, "main").append(tooltip);
  assert.equal(mutationNeedsDiscovery(record(search, "aria-label"), profile), true);
  assert.equal(mutationNeedsDiscovery(record(tooltip, "title"), profile), false);
  assert.equal(mutationNeedsDiscovery(record(byFixtureId(document, "sidebar"), "data-app-shell-left-panel-appearance"), profile), true);
});
