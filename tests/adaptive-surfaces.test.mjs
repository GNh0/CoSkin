import test from "node:test";
import { mutationNeedsDiscovery } from "../src/renderer/mutation-impact.js";
import assert from "node:assert/strict";
import { fixture } from "./paint-fixture.mjs";
import { AppCompatibility } from "../src/renderer/app-compatibility.js";
import { featureWorkspaceSelector } from "../src/renderer/page-surfaces.js";

const full = (api, tag = "div", attributes = {}, computed = {}) =>
  new api.Element(tag, attributes, computed, { ...api.main.rect });
test("native Dot message roles use existing theme paint, skip cached history and restore their original cards", () => {
  const api = fixture();
  const messages = full(api, "div", {
    class: "messaging-root messaging-embedded",
  });
  api.main.append(messages);
  const bubble = full(api, "div", { class: "message-bubble" });
  bubble.style.setProperty("background-color", "rgb(42, 42, 42)");
  const offscreen = full(api, "div", { class: "message-bubble" });
  offscreen.rect = { ...offscreen.rect, y: -3000, height: 600 };
  messages.append(bubble, offscreen);
  const nested = full(api, "div", { class: "message-bubble" });
  api.popover.append(nested);
  assert.deepEqual([...api.discoverMessageSurfaces(api.document)], [bubble]);
  const decoration = api.decorate("message.surface", bubble);
  decoration.set({ background: { color: "#101727", opacity: 0.83 } });
  assert.equal(
    bubble.style.getPropertyValue("background-color"),
    "transparent",
  );
  decoration.dispose();
  assert.equal(
    bubble.style.getPropertyValue("background-color"),
    "rgb(42, 42, 42)",
  );
  offscreen.rect = { ...api.main.rect };
  assert.ok(api.discoverMessageSurfaces(api.document).includes(offscreen));
});
test("a data-only message hotfix maps new native cards and protects excluded subtrees", () => {
  const api = fixture();
  const candidate = full(api, "div", { class: "new-native-card" });
  api.main.append(candidate);
  const input = {
    format: "coskin.app-compatibility",
    formatVersion: 1,
    id: "message-marker",
    appId: "openai.codex.desktop",
    minAppVersion: "26.1013",
    maxAppVersion: "26.1013.65535.65535",
    messageAnchors: [{ classToken: "new-native-card" }],
    protect: [{ attribute: "data-preserve-card" }],
  };
  const policy = new AppCompatibility("26.1013.4894.0", input);
  assert.ok(
    api
      .discoverMessageSurfaces(api.document, policy.profile)
      .includes(candidate),
  );
  candidate.setAttribute("data-preserve-card", "");
  assert.equal(
    api.discoverMessageSurfaces(api.document, policy.profile).length,
    0,
  );
});
test("hotfix protection also excludes legacy shell selectors from paint plans", () => {
  const api = fixture();
  const preserved = full(api, "div", {
    "data-app-shell-compact-page-gutter": "true",
    "data-native-preserve": "true",
  });
  api.main.append(preserved);
  const profile = {
    ...api.defaultCompatibility,
    protect: ['[data-native-preserve="true"]'],
  };
  assert.ok(
    !api
      .sources("app.background", new Map(), profile)
      .some((source) => source.element === preserved),
  );
});
test("a signed-rule paint fix can remove a separator border and shadow without changing its geometry or background", () => {
  const api = fixture(),
    line = new api.Element(
      "div",
      { class: "new-separator" },
      {},
      { x: 0, y: 100, width: 900, height: 1 },
    );
  line.style.setProperty("background-color", "navy");
  line.style.setProperty("border-color", "red");
  line.style.setProperty("box-shadow", "0 1px 1px black");
  api.main.append(line);
  const profile = {
    ...api.defaultCompatibility,
    surfaceFixes: [{ selector: ".new-separator", clear: ["border", "shadow"] }],
  };
  const target = {
    target: "app.background",
    el: api.root,
    paintSources: (retained) =>
      api.sources("app.background", retained, profile),
  };
  const decoration = api.decorate();
  decoration.target = target;
  decoration.set({ background: { color: "#101727", opacity: 0.6 } });
  assert.equal(line.style.getPropertyValue("border-color"), "transparent");
  assert.equal(line.style.getPropertyValue("box-shadow"), "none");
  assert.equal(line.style.getPropertyValue("background-color"), "navy");
  assert.equal(line.getBoundingClientRect().height, 1);
  decoration.dispose();
  assert.equal(line.style.getPropertyValue("border-color"), "red");
  assert.equal(line.style.getPropertyValue("box-shadow"), "0 1px 1px black");
});
test("renamed, overlapping native pane wrappers are discovered while hidden overlays and message cards remain intact", () => {
  const api = fixture(),
    outer = full(api, "div", { class: "future-native-wrapper" }),
    inner = full(api),
    overlay = full(api, "div", {}, { opacity: "0" }),
    message = full(api, "div", { class: "message-bubble" });
  api.main.append(outer, overlay);
  outer.append(inner);
  inner.append(message);
  const elements = api.sources().map((s) => s.element);
  assert.ok(elements.includes(outer));
  assert.ok(elements.includes(inner));
  assert.ok(!elements.includes(overlay));
  assert.ok(!elements.includes(message));
});
test("26.1218 paints an opaque ::before on the decorative aria-hidden backing, separate from its border", () => {
  const api = fixture();
  const backing = full(api, "div", {
    "data-app-shell-surface-backing": "true", "aria-hidden": "true",
  }, { position: "absolute", pointerEvents: "none" });
  const part = {
    content: '""', position: "absolute", pointerEvents: "none", zIndex: "-1",
    width: "1327px", height: "1055px", backgroundColor: "oklab(0.209035 -0.00235052 -0.00640878)",
  };
  backing.rect = { x: 353, y: 36, width: 1327, height: 1055 };
  backing.pseudos = { "::before": part, "::after": { ...part, zIndex: "45" } };
  api.root.append(backing);
  const find = () => api.sources("app.background").find(s => s.element === backing);
  assert.deepEqual([...find().pseudoBackdrops], ["before"]);
  const app = api.decorate();
  app.set({ background: { color: "#101727", opacity: 0.55 } });
  const key = "--coskin-native-before-background";
  assert.equal(backing.style.getPropertyValue(key), "transparent");
  assert.equal(backing.style.getPropertyValue("--coskin-native-after-background"), "");
  backing.pseudos["::before"] = { ...part, zIndex: "45" };
  app.updatePaintSurfaces();
  assert.equal(backing.style.getPropertyValue(key), "");
  backing.pseudos["::before"] = part;
  app.updatePaintSurfaces();
  assert.equal(backing.style.getPropertyValue(key), "transparent");
  app.dispose();
  assert.equal(backing.style.getPropertyValue(key), "");
  for (const unsafe of [{ content: '"label"' }, { width: "24px" }, { pointerEvents: "auto" }, { zIndex: "45" }]) {
    backing.pseudos["::before"] = { ...part, ...unsafe };
    assert.equal(find().pseudoBackdrops.length, 0);
  }
  backing.pseudos["::before"] = part;
  backing.computed.zIndex = "50";
  assert.equal(find(), undefined);
  backing.computed.zIndex = "-1";
  backing.pseudos["::before"] = { ...part, zIndex: "auto" };
  assert.deepEqual([...find().pseudoBackdrops], ["before"]);
  backing.append(full(api, "button"));
  assert.ok(!find()?.pseudoBackdrops?.length);
});

test("a renamed workspace underlay needs one unambiguous, inert match behind the main page", () => {
  const api = fixture();
  const workspace = full(api, "div", { "data-app-shell-workspace": "true" });
  const active = full(api);
  api.main.remove();
  api.root.append(workspace);
  workspace.append(active);
  active.append(api.main);
  const add = () => {
    const el = full(api, "div", { "data-future-panel": "true", "aria-hidden": "true" },
      { position: "absolute", pointerEvents: "none" });
    el.pseudos = {
      "::before": { content: '""', position: "absolute", pointerEvents: "none", zIndex: "-1",
        width: el.rect.width + "px", height: el.rect.height + "px", backgroundColor: "rgb(21, 24, 29)" },
    };
    workspace.prepend(el);
    return el;
  };
  const backing = add(), part = backing.pseudos["::before"];
  const find = (target, profile) => api.sources(target, new Map(), profile).find(s => s.element === backing);
  assert.deepEqual([...find().pseudoBackdrops], ["before"]);
  assert.equal(find().clearImage, false);
  for (const target of ["main.surface", "composer.surface"]) assert.equal(find(target), undefined);
  const app = api.decorate();
  app.set({ background: { color: "#101727", opacity: .55 } });
  const key = "--coskin-native-before-background";
  assert.equal(backing.style.getPropertyValue(key), "transparent");
  assert.equal(backing.style.getPropertyValue("background-color"), "transparent");
  app.dispose();
  assert.equal(backing.style.getPropertyValue("background-color"), "");
  assert.equal(backing.style.getPropertyValue(key), "");
  const duplicate = add();
  assert.equal(find(), undefined);
  duplicate.computed.zIndex = "-1";
  duplicate.pseudos = {};
  for (const fill of ["transparent", "rgba(255, 255, 255, 0)", "oklab(0.2 0 0 / 0)"]) {
    duplicate.computed.backgroundColor = fill;
    assert.ok(find());
  }
  duplicate.computed.backgroundColor = "rgb(12, 16, 26)";
  duplicate.setAttribute("data-app-shell-surface-backing", "true");
  assert.equal(find(), undefined);
  duplicate.computed.backgroundColor = "transparent";
  assert.equal(api.sources("app.background", new Map([[duplicate, {}]])).find(s => s.element === backing), undefined);
  duplicate.computed.display = "none";
  assert.ok(find());
  duplicate.remove();
  for (const [obj, key, bad] of [
    [part, "zIndex", "auto"], [part, "pointerEvents", "auto"], [part, "content", '"label"'],
    [backing.computed, "position", "relative"], [backing.computed, "pointerEvents", "auto"], [backing.computed, "zIndex", "50"],
    [backing.rect, "x", backing.rect.x + 150], [backing.rect, "height", 90],
    [backing, "textContent", "keep"], [api.main.computed, "visibility", "hidden"],
  ]) {
    const initial = obj[key];
    obj[key] = bad;
    assert.equal(find(), undefined, key);
    obj[key] = initial;
  }
  for (const [el, key, value] of [
    [workspace, "inert", ""], [workspace, "aria-hidden", "true"],
    [workspace, "role", "dialog"], [backing, "role", "status"], [backing, "hidden", ""],
  ]) {
    el.setAttribute(key, value);
    assert.equal(find(), undefined, key);
    el.removeAttribute(key);
  }
  assert.equal(find("app.background", { ...api.defaultCompatibility, protect: ["[data-future-panel]"] }), undefined);
  backing.computed.zIndex = "-1";
  part.zIndex = "auto";
  assert.deepEqual([...find().pseudoBackdrops], ["before"]);
  delete backing.pseudos["::before"];
  backing.computed.backgroundColor = "rgb(0, 0, 0)";
  const flat = api.decorate();
  flat.set({ background: { color: "#101727" } });
  assert.equal(backing.style.getPropertyValue("background-color"), "transparent");
  backing.rect.x += 24;
  flat.updatePaintSurfaces();
  assert.equal(backing.style.getPropertyValue("background-color"), "transparent");
  flat.dispose();
  backing.rect.x -= 24;
  assert.ok(find());
  backing.append(full(api, "button"));
  assert.equal(find(), undefined);
});

test("a renamed backing survives transparent layout wrappers without entering a hidden or ambiguous branch", () => {
  const api = fixture();
  const div = (attrs = {}, style = {}) => full(api, "div", attrs, style);
  const ws = div({ "data-app-shell-workspace": "true" });
  const group = div({}, { display: "contents" });
  const nested = div({}, { display: "contents" });
  const page = div();
  api.main.remove();
  api.root.append(ws);
  ws.append(group, page);
  page.append(api.main);
  group.append(nested);
  const add = (parent) => {
    const el = div({ "aria-hidden": "true" }, {
      position: "absolute", pointerEvents: "none",
    });
    el.pseudos = { "::before": {
      content: '""', position: "absolute", pointerEvents: "none", zIndex: "-1",
      width: el.rect.width + "px", height: el.rect.height + "px", backgroundColor: "black",
    } };
    parent.append(el);
    return el;
  };
  group.rect.width = nested.rect.width = 0;
  group.rect.height = nested.rect.height = 0;
  const backing = add(nested);
  const app = api.decorate();
  app.set({ background: { color: "#182038" } });
  const key = "--coskin-native-before-background";
  const check = (keep, why) => {
    app.updatePaintSurfaces();
    assert.equal(backing.style.getPropertyValue(key), keep ? "transparent" : "", why);
    assert.equal(group.style.getPropertyValue(key), "");
  };
  check(true, "two layout wrappers");
  nested.nodeType = group.nodeType = backing.nodeType = 1;
  const changed = (addedNodes, removedNodes) => mutationNeedsDiscovery([
    { type: "childList", target: nested, addedNodes, removedNodes }
  ]);
  assert.equal(changed([backing], []), true);
  assert.equal(changed([], [backing]), true);
  const incoming = Object.assign(div({}, {display: "contents"}), {nodeType: 1});
  incoming.append(div({"aria-hidden": "true"}));
  assert.equal(changed([incoming], []), true);
  assert.equal(changed([Object.assign(div(), {nodeType: 1})], []), false);
  api.root.setAttribute("data-app-shell-focus-area", "main");
  assert.equal(changed([backing], []), true, "workspace inside a shell");
  assert.equal(changed([], [backing]), true, "backing removed from layout group");
  api.root.removeAttribute("data-app-shell-focus-area");
  const sibling = add(page);
  check(false, "duplicate along the active ancestor chain");
  backing.remove();
  check(false, "detached");
  assert.equal(sibling.style.getPropertyValue(key), "transparent");
  sibling.remove();
  nested.append(backing);
  check(true, "moved back");
  assert.equal(sibling.style.getPropertyValue(key), "");
  const ignored = add(api.main);
  check(true, "leave message content alone");
  assert.equal(ignored.style.getPropertyValue(key), "");
  ignored.remove();
  for (const [attr, value] of [
    ["inert", ""], ["aria-hidden", "true"], ["hidden", ""],
    ["role", "dialog"], ["tabindex", "0"], ["data-app-shell-workspace", "true"],
  ]) {
    group.setAttribute(attr, value);
    check(false, attr);
    group.removeAttribute(attr);
    check(true, "restore " + attr);
  }
  group.computed.display = "block";
  check(false, "ordinary layout boundary");
  group.computed.display = "contents";
  const other = add(ws);
  check(false, "overlapping backdrops");
  assert.equal(other.style.getPropertyValue(key), "");
  other.remove();
  check(true, "single candidate again");
  for (let n = 0; n < 28; n++) nested.append(div());
  check(false, "budget applies across wrapper levels");
  nested.children.at(-1).remove();
  check(true, "32 elements in all");
  app.dispose();
  assert.equal(backing.style.getPropertyValue(key), "");
  assert.equal(api.document.head.children.length, 0);
});

test("full-pane empty pseudo backgrounds share ownership and restore without leaving style sheets after the last decoration", () => {
  const api = fixture();
  api.main.pseudos = {
    "::before": {
      content: '""',
      position: "absolute",
      pointerEvents: "none",
      width: String(api.main.rect.width),
      height: String(api.main.rect.height),
      backgroundColor: "rgb(24, 24, 24)",
    },
  };
  const app = api.decorate(),
    main = api.decorate("main.surface", api.main);
  app.set({ background: { color: "#101727", opacity: 0.6 } });
  main.set({ background: { color: "#101727", opacity: 0.2 } });
  assert.equal(
    api.main.style.getPropertyValue("--coskin-native-before-background"),
    "transparent",
  );
  assert.equal(api.document.head.children.length, 1);
  app.dispose();
  assert.equal(
    api.main.style.getPropertyValue("--coskin-native-before-background"),
    "transparent",
  );
  main.dispose();
  assert.equal(
    api.main.style.getPropertyValue("--coskin-native-before-background"),
    "",
  );
  assert.equal(api.document.head.children.length, 0);
});
test("pseudo icons, text-bearing pseudo content, interactive overlays and embedded content do not become page paint", () => {
  for (const mutation of [
    (s) => (s.width = "16"),
    (s) => (s.content = '"status"'),
    (s) => (s.pointerEvents = "auto"),
    (s) => (s.position = "relative"),
  ]) {
    const api = fixture(),
      p = {
        content: '""',
        position: "absolute",
        pointerEvents: "none",
        width: String(api.main.rect.width),
        height: String(api.main.rect.height),
      };
    mutation(p);
    api.main.pseudos = { "::before": p };
    assert.equal(
      api.sources().find((s) => s.element === api.main)?.pseudoBackdrops.length,
      0,
    );
  }
});
test("auto-sized workspace pseudo paint is found on ambiguous branches without clearing their own paint", () => {
  const api = fixture();
  const workspace = full(api),
    sibling = full(api);
  workspace.style.setProperty("background-color", "navy");
  workspace.pseudos = {
    "::before": {
      content: '\"\"',
      position: "absolute",
      pointerEvents: "none",
      width: "auto",
      height: "auto",
      top: "46px",
      bottom: "0px",
      left: "0px",
      right: "0px",
    },
  };
  api.main.append(workspace, sibling);
  const plan = api.sources().find((source) => source.element === workspace);
  assert.equal(plan.pseudoOnly, true);
  assert.deepEqual([...plan.pseudoBackdrops], ["before"]);
  const decoration = api.decorate();
  decoration.set({ background: { color: "#101727", opacity: 0.6 } });
  assert.equal(workspace.style.getPropertyValue("background-color"), "navy");
  assert.equal(
    workspace.style.getPropertyValue("--coskin-native-before-background"),
    "transparent",
  );
  decoration.dispose();
  assert.equal(
    workspace.style.getPropertyValue("--coskin-native-before-background"),
    "",
  );
});
test("paint plans reuse structural discovery until mutation, resize or policy invalidation and cannot outlive disposal", () => {
  const api = fixture(),
    session = new api.PaintDiscoverySession();
  let discoveries = 0;
  const discover = () => {
    discoveries++;
    return [api.main];
  };
  let finish = session.beginPass();
  session.plan(api.root, "app.background", discover);
  session.plan(api.root, "app.background", discover);
  finish();
  finish = session.beginPass();
  session.plan(api.root, "app.background", discover);
  assert.equal(discoveries, 1);
  assert.equal(session.snapshot.stats.planHits, 1);
  finish();
  session.invalidate();
  session.plan(api.root, "app.background", discover);
  assert.equal(discoveries, 2);
  session.dispose();
  assert.equal(session.plan(api.root, "app.background", discover).length, 0);
});
test("a new footer fade without old utility classes is cleared and restores its exact original background image", () => {
  const api = fixture(),
    mask = new api.Element(
      "div",
      { "aria-hidden": "true", class: "native-unknown-mask" },
      {
        position: "absolute",
        pointerEvents: "none",
        backgroundImage: "linear-gradient(black, transparent)",
      },
      { ...api.footer.rect, y: api.footer.rect.y - 32, height: 32 },
    );
  api.timeline.append(mask);
  assert.ok(api.sources().some((s) => s.element === mask && s.clearImage));
  const decoration = api.decorate();
  decoration.set({ background: { color: "#101727", opacity: 0.6 } });
  assert.equal(mask.style.getPropertyValue("background-image"), "none");
  decoration.dispose();
  assert.equal(mask.style.getPropertyValue("background-image"), "");
});
function workspaceScans(api) {
  const query = api.root.querySelectorAll.bind(api.root);
  let scans = 0;
  api.root.querySelectorAll = (selector) => {
    if (selector === featureWorkspaceSelector) scans++;
    return query(selector);
  };
  return () => scans;
}
test("a full paint pass queries workspace rows once and never retains hidden or detached wrappers", () => {
  const api = fixture(), scans = workspaceScans(api);
  const wrapper = full(api);
  api.main.append(wrapper);
  const found = () => api.sources().some((s) => s.element === wrapper);
  assert.ok(found());
  assert.equal(scans(), 1);
  wrapper.setAttribute("aria-hidden", "true");
  assert.ok(!found());
  wrapper.removeAttribute("aria-hidden");
  assert.ok(found());
  wrapper.computed.visibility = "hidden";
  assert.ok(!found());
  wrapper.computed.visibility = "visible";
  assert.ok(found());
  wrapper.remove();
  assert.ok(!found());
  assert.equal(scans(), 6);
});
test("one-pass discovery reuses geometry, then resize and a new pass invalidate it", () => {
  const api = fixture(),
    snapshot = new api.PaintSnapshot();
  api.sources("app.background", new Map(), undefined, snapshot);
  const reads = snapshot.stats.boundsReads,
    styles = snapshot.stats.styleReads;
  api.sources("app.background", new Map(), undefined, snapshot);
  assert.equal(snapshot.stats.boundsReads, reads);
  assert.equal(snapshot.stats.styleReads, styles);
  assert.ok(snapshot.stats.boundsHits > 0);
  const wrapper = full(api);
  api.main.append(wrapper);
  assert.ok(api.sources().some((s) => s.element === wrapper));
  wrapper.rect.width = 20;
  assert.ok(!api.sources().some((s) => s.element === wrapper));
});
test("main and app share workspace queries for one pass and follow the newly active page next pass", () => {
  const api = fixture();
  const frame = full(api, "div", {
    "data-app-shell-frame": "true",
    "data-app-shell-page-surface": "true",
  });
  api.root.append(frame);
  const row = () => {
    const workspace = full(api, "div", { "data-app-shell-workspace-row": "true" });
    frame.append(workspace);
    workspace.append(full(api));
    return workspace;
  };
  const a = row(), b = row();
  b.setAttribute("hidden", "");
  const scans = workspaceScans(api);
  const check = (active, inactive) => {
    const snapshot = new api.PaintSnapshot();
    for (const target of ["main.surface", "app.background"]) {
      const found = api.sources(target, new Map(), undefined, snapshot).map((s) => s.element);
      assert.ok(found.includes(active.children[0]));
      assert.ok(!found.includes(inactive.children[0]));
    }
  };
  check(a, b);
  assert.equal(scans(), 1);
  a.setAttribute("hidden", "");
  b.removeAttribute("hidden");
  check(b, a);
  assert.equal(scans(), 2);
  b.remove();
  check(row(), a);
  assert.equal(scans(), 3);
});
test("discovery pass ownership is idempotent and does not survive shutdown or out-of-order completion", () => {
  const api = fixture(),
    session = new api.PaintDiscoverySession(),
    first = session.beginPass(),
    a = session.snapshot,
    second = session.beginPass(),
    b = session.snapshot;
  assert.notEqual(a, b);
  first();
  first();
  assert.equal(session.snapshot, b);
  second();
  assert.equal(session.snapshot, null);
  const finish = session.beginPass();
  session.dispose();
  finish();
  session.beginPass()();
  assert.equal(session.snapshot, null);
});
test("a bounded hotfix can discover a new native marker without updating renderer code", () => {
  const api = fixture(),
    extra = full(api, "section", { "data-future-main": "true" });
  api.root.append(extra);
  assert.ok(!api.sources().some((s) => s.element === extra));
  const policy = new AppCompatibility("26.1013.4894.0", {
    format: "coskin.app-compatibility",
    formatVersion: 1,
    id: "new-marker",
    appId: "openai.codex.desktop",
    minAppVersion: "26.1013",
    maxAppVersion: "26.1013.65535.65535",
    anchors: [{ tag: "section", attribute: "data-future-main", value: "true" }],
  });
  assert.ok(
    api
      .sources("app.background", new Map(), policy.profile)
      .some((s) => s.element === extra),
  );
  policy.update(null);
  assert.ok(
    !api
      .sources("app.background", new Map(), policy.profile)
      .some((s) => s.element === extra),
  );
});
