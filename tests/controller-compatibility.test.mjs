import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { workspaceBundle } from "./workspace-bundle.mjs";
import { AppCompatibility } from "../src/renderer/app-compatibility.js";
const compiled = await build({
  stdin: {
    contents: 'export {Controller} from "./src/renderer/controller.js"',
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
  plugins: [workspaceBundle()],
});
const { Controller } = await import(
  "data:text/javascript;base64," +
    Buffer.from(compiled.outputFiles[0].text).toString("base64")
);
const patch = {
  format: "coskin.app-compatibility",
  formatVersion: 1,
  id: "live-fix",
  appId: "openai.codex.desktop",
  minAppVersion: "26.1013",
  maxAppVersion: "26.1013.65535.65535",
};
function runtime() {
  const controller = Object.create(Controller.prototype);
  Object.assign(controller, {
    pending: new Map(),
    decorations: new Map(),
    adapter: {
      compatibility: new AppCompatibility("26.1013.40934"),
      paintDiscovery: { invalidate() {} },
    },
    observeNativeSurfaces() {},
    render() {
      this.renders = (this.renders || 0) + 1;
    },
  });
  return controller;
}
test("live compatibility updates preserve edits and preview, then apply without rebuilding the controller", () => {
  const controller = runtime();
  controller.panel = { dirty: true };
  assert.equal(controller.receiveCompatibility(patch).reason, "busy");
  assert.equal(controller.adapter.compatibility.hotfix, null);
  controller.panel.dirty = false;
  controller.preview = {};
  assert.equal(controller.receiveCompatibility(patch).reason, "busy");
  controller.preview = null;
  assert.equal(controller.receiveCompatibility(patch).applied, true);
  assert.equal(controller.adapter.compatibility.hotfix.id, "live-fix");
  assert.equal(controller.renders, 1);
});
test("a failed live rule restores the prior renderer policy and a disposed controller rejects late delivery", () => {
  const controller = runtime();
  controller.render = function () {
    if (this.adapter.compatibility.hotfix)
      throw Error("synthetic paint failure");
  };
  assert.equal(controller.receiveCompatibility(patch).reason, "render");
  assert.equal(controller.adapter.compatibility.hotfix, null);
  controller.disposed = true;
  assert.equal(controller.receiveCompatibility(patch).reason, "disposed");
});
