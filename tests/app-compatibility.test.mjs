import test from "node:test";
import assert from "node:assert/strict";
import {
  AppCompatibility,
  validateCompatibilityHotfix,
} from "../src/renderer/app-compatibility.js";
import {
  discoveryMutationOptions,
  mutationNeedsDiscovery,
} from "../src/renderer/mutation-impact.js";

const hotfix = () => ({
  format: "coskin.app-compatibility",
  formatVersion: 1,
  id: "codex-26.1013-test",
  appId: "openai.codex.desktop",
  minAppVersion: "26.1013",
  maxAppVersion: "26.1013.65535.65535",
  strategies: { shell: { maxDepth: 22 } },
  anchors: [{ tag: "section", attribute: "data-future-main", value: "true" }],
  messageAnchors: [{ tag: "div", classToken: "future-message" }],
});
test("version-bounded app hotfixes replace policy without changing the theme or accepting executable selectors", () => {
  const policy = new AppCompatibility("26.1013.4894.0");
  const input = hotfix();
  policy.update(input);
  assert.equal(policy.applicable, true);
  assert.equal(policy.profile.shell.maxDepth, 22);
  assert.deepEqual(policy.profile.anchors, [
    'section[data-future-main="true"]',
  ]);
  input.strategies.shell.maxDepth = 2;
  assert.equal(policy.profile.shell.maxDepth, 22);
  assert.ok(Object.isFrozen(policy.profile));
  assert.ok(Object.isFrozen(policy.profile.shell));
  assert.deepEqual(policy.profile.messageAnchors, ["div.future-message"]);
  const other = new AppCompatibility("26.1014.1.0", hotfix());
  assert.equal(other.applicable, false);
  assert.equal(other.profile.shell.maxDepth, 20);
  policy.update(null);
  assert.equal(policy.hotfix, null);
  assert.equal(policy.profile.anchors.length, 0);
});
test("invalid or unbounded hotfixes never replace a working policy", () => {
  const policy = new AppCompatibility("26.1013.4894.0", hotfix()),
    previous = policy.profile;
  for (const mutate of [
    (d) => (d.script = "alert(1)"),
    (d) => (d.appId = "other"),
    (d) => (d.strategies.shell.maxNodes = 1000000),
    (d) => (d.strategies.shell.maxDepth = 3.5),
    (d) => (d.anchors[0].tag = "script"),
    (d) => (d.messageAnchors[0].tag = "script"),
    (d) => (d.messageAnchors[0].classToken = "message,body"),
    (d) => (d.messageAnchors[0].attribute = "data-conflict"),
    (d) =>
      (d.surfaceFixes = [{ locator: { classToken: "x" }, clear: ["display"] }]),
    (d) =>
      (d.surfaceFixes = [
        { locator: { classToken: "x" }, clear: ["border", "border"] },
      ]),
    (d) => (d.anchors[0].value = 'true"] *'),
    (d) => (d.maxAppVersion = "26.1012"),
    (d) => (d.strategies.pseudo = { enabled: "true" }),
    (d) => (d.protect = Array(17).fill({ attribute: "data-protected" })),
  ]) {
    const input = hotfix();
    mutate(input);
    assert.throws(() => policy.update(input));
    assert.equal(policy.profile, previous);
  }
  assert.throws(() => validateCompatibilityHotfix(undefined));
});
test("an ended compatibility session cannot be reactivated by a late hotfix", () => {
  const policy = new AppCompatibility("unknown", hotfix());
  assert.equal(policy.applicable, false);
  policy.dispose();
  policy.dispose();
  assert.throws(() => policy.update(hotfix()));
  assert.equal(policy.diagnostics().disposed, true);
});
test("hotfix marker attributes join native observation while streamed content class changes do not invalidate shell plans", () => {
  const policy = new AppCompatibility("26.1013.4894.0", hotfix());
  assert.ok(
    discoveryMutationOptions(policy.profile).attributeFilter.includes(
      "data-future-main",
    ),
  );
  assert.ok(
    discoveryMutationOptions(policy.profile).attributeFilter.includes("class"),
  );
  const content = {
    nodeType: 1,
    closest: (selector) => (selector.includes("article") ? {} : null),
    matches: () => false,
    querySelectorAll: () => [],
    querySelector: () => null,
  };
  assert.equal(
    mutationNeedsDiscovery([
      {
        type: "attributes",
        attributeName: "class",
        target: content,
        addedNodes: [],
        removedNodes: [],
      },
    ]),
    false,
  );
  policy.update(null);
  assert.ok(
    !discoveryMutationOptions(policy.profile).attributeFilter.includes(
      "data-future-main",
    ),
  );
});
