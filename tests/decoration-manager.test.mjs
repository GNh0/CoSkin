import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { workspaceBundle } from "./workspace-bundle.mjs";

const { outputFiles } = await build({
  entryPoints: ["src/renderer/decoration-manager.js"],
  bundle: true, write: false, format: "esm", platform: "node", plugins: [workspaceBundle()],
  external: ["./layers.js"],
});
const source = outputFiles[0].text.replace(/import\s*\{[^}]*\}\s*from\s*"\.\/layers\.js";?/, "const Decoration = class {};");
const { DecorationManager } = await import("data:text/javascript," + encodeURIComponent(source));

test("a decoration whose layers the app removed from a still-connected host is rebuilt", () => {
  const host = { isConnected: true };
  const created = [];
  const manager = new DecorationManager({
    create(target) {
      const decoration = {
        target, root: { parentElement: host }, disposed: false,
        dispose() { this.disposed = true; }, transition() {}, position() {}, setScrollPaused() {}, setPlaying() {}, cancel() {},
      };
      created.push(decoration);
      return decoration;
    },
  });
  const plan = { target: { el: host, target: "app.background", item: null }, final: { style: {} }, flags: {}, active: false, activeMotion: { mode: "none" }, decorated: true };
  const options = { partial: false, blocked: false, scrolling: false, suspended: false, hidden: false };
  manager.reconcile([plan], options);
  manager.reconcile([plan], options);
  assert.equal(created.length, 1, "an attached decoration is reused");
  created[0].root.parentElement = null; // Codex mounted into #root and dropped our child
  manager.reconcile([plan], options);
  assert.equal(created.length, 2);
  assert.equal(created[0].disposed, true);
  assert.equal(manager.decorations.get(host), created[1]);
});

test("a decoration the app removed triggers discovery; one CoSkin disposed does not", async () => {
  const { mutationNeedsDiscovery } = await import("../src/renderer/mutation-impact.js");
  const host = { nodeType: 1, closest: () => null, matches: () => false, querySelector: () => null, querySelectorAll: () => [] };
  const layer = (disposed) => ({
    nodeType: 1, closest: (s) => (s.includes("data-coskin") ? layer : null),
    matches: (s) => s === "[data-coskin-decoration]:not([data-coskin-disposed])" ? !disposed : false,
    querySelector: () => null, querySelectorAll: () => [],
  });
  const record = (node) => ({ type: "childList", target: host, addedNodes: [], removedNodes: [node] });
  assert.equal(mutationNeedsDiscovery([record(layer(false))]), true);
  assert.equal(mutationNeedsDiscovery([record(layer(true))]), false);
});
