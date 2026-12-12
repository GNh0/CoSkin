import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { GuestScripting, guestBridgeSource, mcpSandboxURL } from "../src/renderer/guest-bridge.js";

// One window shared by two JavaScript worlds: the page world sees the webview's
// Electron methods, CoSkin's isolated world sees only the element's DOM.
function worlds(url = "codex-sandbox://mcp-app-0a1b.web-sandbox.oaiusercontent.com/index.html") {
  const window = new EventTarget();
  window.postMessage = (data) =>
    queueMicrotask(() => window.dispatchEvent(Object.assign(new Event("message"), { data: structuredClone(data), source: window })));
  const attributes = new Map();
  const executed = [];
  const element = {
    hasAttribute: (name) => attributes.has(name),
    getAttribute: (name) => attributes.get(name) ?? null,
    setAttribute: (name, value) => attributes.set(name, String(value)),
  };
  const pageView = { ...element, getURL: () => url, executeJavaScript: async (program) => (executed.push(program), { painted: program.length }) };
  const document = { querySelectorAll: () => [pageView] };
  return { window, isolatedView: element, pageView, executed, document };
}

test("the isolated renderer runs guest paint through the page-world helper", async () => {
  const w = worlds();
  vm.runInNewContext(guestBridgeSource(), { window: w.window, document: w.document, URL, Object, Promise, String, RegExp });
  const scripting = new GuestScripting(w.window);
  assert.equal(scripting.direct(w.isolatedView), false);
  const result = await scripting.run(w.isolatedView, "paint()");
  assert.deepEqual(result, { painted: 7 });
  assert.deepEqual(w.executed, ["paint()"]);
  assert.match(w.isolatedView.getAttribute("data-coskin-guest"), /^[0-9a-f-]{36}$/);
  vm.runInNewContext(guestBridgeSource(), { window: w.window, document: w.document, URL, Object, Promise, String, RegExp });
  await scripting.run(w.isolatedView, "again()");
  assert.deepEqual(w.executed, ["paint()", "again()"], "a second install does not add a second handler");
  scripting.dispose();
});

test("the helper refuses guests outside the MCP sandbox and the renderer times out without a helper", async () => {
  const outside = worlds("https://example.com/");
  vm.runInNewContext(guestBridgeSource(), { window: outside.window, document: outside.document, URL, Object, Promise, String, RegExp });
  const scripting = new GuestScripting(outside.window);
  await assert.rejects(scripting.run(outside.isolatedView, "paint()"), { name: "NotAllowed" });
  assert.deepEqual(outside.executed, []);
  scripting.dispose();

  const missing = worlds();
  const waiting = new GuestScripting(missing.window, 20);
  await assert.rejects(waiting.run(missing.isolatedView, "paint()"), { name: "TimeoutError" });
  waiting.dispose();
});

test("main-world renderers keep calling the webview directly and URL checks match the sandbox rule", async () => {
  const w = worlds();
  const scripting = new GuestScripting(w.window);
  assert.equal(scripting.direct(w.pageView), true);
  assert.deepEqual(await scripting.run(w.pageView, "x"), { painted: 1 });
  assert.equal(scripting.sandboxView(w.pageView), true);
  assert.equal(scripting.sandboxView({ getAttribute: () => "codex-sandbox://mcp-app-0a1b.web-sandbox.oaiusercontent.com/" }), true);
  assert.equal(scripting.sandboxView({ getURL: () => { throw Error("not ready"); } }), false);
  for (const url of ["codex-sandbox://mcp-app-0a1b.web-sandbox.oaiusercontent.com:8080/", "codex-sandbox://user@mcp-app-0a1b.web-sandbox.oaiusercontent.com/", "codex-sandbox://mcp-app-zz.web-sandbox.oaiusercontent.com/", "https://mcp-app-0a1b.web-sandbox.oaiusercontent.com/"])
    assert.equal(mcpSandboxURL(url), false, url);
  scripting.dispose();
});

test("the page helper source runs in a bare world without bundler helpers", async () => {
  const { build } = await import("esbuild");
  const bundle = await build({ entryPoints: ["src/renderer/guest-bridge.js"], bundle: true, write: false, format: "iife",
    globalName: "bridge", keepNames: true, minify: true, platform: "browser" });
  const exported = vm.runInNewContext(bundle.outputFiles[0].text + ";bridge", { URL, Object, crypto, setTimeout, clearTimeout });
  const w = worlds();
  // Only what a page world has: no __name or other bundle-scope helpers.
  vm.runInNewContext(exported.guestBridgeSource(), { window: w.window, document: w.document, URL, Object, Promise, String, RegExp, Array });
  const scripting = new GuestScripting(w.window);
  assert.deepEqual(await scripting.run(w.isolatedView, "paint()"), { painted: 7 });
  scripting.dispose();
});
